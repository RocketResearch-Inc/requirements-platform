/**
 * Zero-Custody Service Pledges & Direct Delegation Domain Service.
 *
 * Product decision: platform key custody is deferred.
 * Donors post non-binding service pledges describing a resource/quota they are
 * willing to delegate directly to an implementer off-platform.
 *
 * SAFETY & LIMITS:
 * - The platform NEVER receives, stores, proxies, or displays real credentials.
 * - Any input resembling an API key, token, or private key is explicitly rejected.
 * - A pledge does NOT guarantee access; donor and implementer coordinate direct
 *   scoped delegation off-platform and the donor may withdraw at any time.
 */

import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canManageOwnedResource,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";
import { looksLikeRealCredential } from "./service-keys-service.ts";

export type ServicePledgeStatus = "PLEDGED" | "DELEGATED_DIRECTLY" | "WITHDRAWN" | "EXPIRED";

export interface ServicePledgeRecord {
  id: string;
  projectId: string;
  donorId: string;
  serviceName: string;
  scopeSummary: string;
  quotaLabel: string;
  delegationNotes: string | null;
  status: ServicePledgeStatus;
  expiresAt: Date | null;
  delegatedAt: Date | null;
  withdrawnAt: Date | null;
  createdAt: Date;
}

export interface PledgeProjectContext extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
}

export interface ServicePledgeRepository {
  listByProject(projectId: string): Promise<ServicePledgeRecord[]>;
  createPledge(data: {
    projectId: string;
    donorId: string;
    serviceName: string;
    scopeSummary: string;
    quotaLabel: string;
    delegationNotes: string | null;
    expiresAt: Date | null;
  }): Promise<ServicePledgeRecord>;
  findById(pledgeId: string): Promise<ServicePledgeRecord | null>;
  updatePledgeStatus(
    pledgeId: string,
    data: {
      status: ServicePledgeStatus;
      delegatedAt?: Date | null;
      withdrawnAt?: Date | null;
    },
  ): Promise<ServicePledgeRecord>;
}

export type CreatePledgeOutcome =
  | { ok: true; statusCode: 201; pledge: ServicePledgeRecord }
  | { ok: false; statusCode: 400 | 401 | 404 | 409; error?: string; errors?: string[] };

export type ListPledgesOutcome =
  | { ok: true; statusCode: 200; pledges: ServicePledgeRecord[] }
  | { ok: false; statusCode: 401 | 404; error: string };

export type UpdatePledgeOutcome =
  | { ok: true; statusCode: 200; pledge: ServicePledgeRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string };

export function resolveEffectivePledgeStatus(
  pledge: Pick<ServicePledgeRecord, "status" | "withdrawnAt" | "delegatedAt" | "expiresAt">,
  now: Date = new Date(),
): ServicePledgeStatus {
  if (pledge.withdrawnAt || pledge.status === "WITHDRAWN") return "WITHDRAWN";
  if (pledge.delegatedAt || pledge.status === "DELEGATED_DIRECTLY") return "DELEGATED_DIRECTLY";
  if (pledge.expiresAt && pledge.expiresAt.getTime() <= now.getTime()) return "EXPIRED";
  return "PLEDGED";
}

export async function createServicePledge(params: {
  user: EntitlementUser | null | undefined;
  project: PledgeProjectContext | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  repo: Pick<ServicePledgeRepository, "createPledge">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<CreatePledgeOutcome> {
  const { user, project, rawBody, config, repo, inviteToken } = params;
  const now = params.now ?? new Date();

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in with an account to post a service pledge." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (project.status !== "OPEN" && project.status !== "EVALUATING") {
    return {
      ok: false,
      statusCode: 409,
      error: `Cannot post a service pledge on a project in ${project.status} status.`,
    };
  }

  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, statusCode: 400, errors: ["Service pledge payload must be a JSON object."] };
  }

  const input = rawBody as Record<string, unknown>;
  const errors: string[] = [];

  const serviceName = typeof input.serviceName === "string" ? input.serviceName.trim() : "";
  const scopeSummary = typeof input.scopeSummary === "string" ? input.scopeSummary.trim() : "";
  const quotaLabel = typeof input.quotaLabel === "string" ? input.quotaLabel.trim() : "";
  const delegationNotes =
    typeof input.delegationNotes === "string" && input.delegationNotes.trim().length > 0
      ? input.delegationNotes.trim()
      : null;

  if (serviceName.length < 2 || serviceName.length > 100) {
    errors.push("Service name must be between 2 and 100 characters.");
  }
  if (scopeSummary.length < 4 || scopeSummary.length > 300) {
    errors.push("Intended scope must be between 4 and 300 characters.");
  }
  if (quotaLabel.length < 2 || quotaLabel.length > 120) {
    errors.push("Estimated quota or cap must be between 2 and 120 characters.");
  }
  if (delegationNotes && delegationNotes.length > 400) {
    errors.push("Direct delegation notes must be 400 characters or fewer.");
  }

  // Strictly block any real secret/token/key from entering a zero-custody pledge
  const forbiddenSecretFields = ["rawKey", "apiKey", "secret", "token", "credentials", "privateKey"];
  const hasSecretField = forbiddenSecretFields.some(
    (k) => typeof input[k] === "string" && (input[k] as string).trim().length > 0,
  );
  if (
    hasSecretField ||
    looksLikeRealCredential(serviceName) ||
    looksLikeRealCredential(scopeSummary) ||
    looksLikeRealCredential(quotaLabel) ||
    (delegationNotes !== null && looksLikeRealCredential(delegationNotes))
  ) {
    errors.push(
      "Do not enter real API keys, tokens, or secrets. This platform never stores or proxies credentials; post only non-secret pledge metadata for direct off-platform delegation.",
    );
  }

  let expiresAt: Date | null = null;
  if (input.expiresInDays !== undefined && input.expiresInDays !== null && input.expiresInDays !== "") {
    if (
      typeof input.expiresInDays !== "number" ||
      !Number.isInteger(input.expiresInDays) ||
      input.expiresInDays < 1 ||
      input.expiresInDays > 365
    ) {
      errors.push("expiresInDays must be an integer between 1 and 365.");
    } else {
      expiresAt = new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000);
    }
  }

  if (errors.length > 0) {
    return { ok: false, statusCode: 400, errors };
  }

  const pledge = await repo.createPledge({
    projectId: project.id,
    donorId: user.id,
    serviceName,
    scopeSummary,
    quotaLabel,
    delegationNotes,
    expiresAt,
  });

  return { ok: true, statusCode: 201, pledge };
}

export async function listProjectServicePledges(params: {
  user: EntitlementUser | null | undefined;
  project: PledgeProjectContext | null | undefined;
  config: PlatformConfig;
  repo: Pick<ServicePledgeRepository, "listByProject">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ListPledgesOutcome> {
  const { user, project, config, repo, inviteToken } = params;
  const now = params.now ?? new Date();

  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    if (
      project.visibility === "PUBLIC" &&
      !user &&
      config.platformMode === "self-hosted" &&
      config.requireAuthToBrowse
    ) {
      return { ok: false, statusCode: 401, error: "Authentication required to browse this workspace." };
    }
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const raw = await repo.listByProject(project.id);
  const pledges = raw.map((p) => ({
    ...p,
    status: resolveEffectivePledgeStatus(p, now),
  }));

  return { ok: true, statusCode: 200, pledges };
}

export async function transitionServicePledge(params: {
  user: EntitlementUser | null | undefined;
  project: PledgeProjectContext | null | undefined;
  pledgeId: string;
  action: "MARK_DELEGATED" | "WITHDRAW";
  config: PlatformConfig;
  repo: Pick<ServicePledgeRepository, "findById" | "updatePledgeStatus">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<UpdatePledgeOutcome> {
  const { user, project, pledgeId, action, config, repo, inviteToken } = params;
  const now = params.now ?? new Date();

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to update a service pledge." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    return { ok: false, statusCode: 404, error: "Service pledge not found." };
  }

  const existing = await repo.findById(pledgeId);
  if (!existing || existing.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Service pledge not found." };
  }

  if (!canManageOwnedResource(user, existing.donorId, config)) {
    return { ok: false, statusCode: 403, error: "Only the donor can update or withdraw this service pledge." };
  }

  const effectiveStatus = resolveEffectivePledgeStatus(existing, now);
  if (effectiveStatus === "WITHDRAWN") {
    return { ok: false, statusCode: 409, error: "This service pledge has already been withdrawn." };
  }

  if (action === "MARK_DELEGATED") {
    if (effectiveStatus === "EXPIRED") {
      return { ok: false, statusCode: 409, error: "Cannot mark an expired service pledge as directly delegated." };
    }
    const updated = await repo.updatePledgeStatus(pledgeId, {
      status: "DELEGATED_DIRECTLY",
      delegatedAt: existing.delegatedAt ?? now,
    });
    return { ok: true, statusCode: 200, pledge: { ...updated, status: "DELEGATED_DIRECTLY" } };
  }

  const updated = await repo.updatePledgeStatus(pledgeId, {
    status: "WITHDRAWN",
    withdrawnAt: now,
  });
  return { ok: true, statusCode: 200, pledge: { ...updated, status: "WITHDRAWN" } };
}
