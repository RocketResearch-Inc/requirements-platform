/**
 * Local mock service for Donated Bound Service Keys.
 *
 * Allows account holders to pledge/donate synthetic, project-bound service key
 * grants toward arbitrary accessible projects they want to see implemented.
 *
 * SAFETY: Never accepts, stores, or transmits real credentials. Any text
 * resembling a real API key or secret token is explicitly rejected.
 */

import { randomBytes } from "node:crypto";
import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canManageOwnedResource,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";

export type BoundServiceKeyStatus = "ACTIVE" | "REVOKED" | "EXPIRED" | "EXHAUSTED";

export interface BoundServiceKeyGrant {
  id: string;
  projectId: string;
  donorId: string;
  serviceName: string;
  scopeSummary: string;
  quotaLabel: string;
  /** Synthetic local mock identifier only (never a real secret or API key). */
  mockKeyRef: string;
  status: BoundServiceKeyStatus;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface ServiceKeyProjectContext extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
}

export interface BoundServiceKeyRepository {
  listByProject(projectId: string): Promise<BoundServiceKeyGrant[]>;
  createGrant(data: {
    projectId: string;
    donorId: string;
    serviceName: string;
    scopeSummary: string;
    quotaLabel: string;
    mockKeyRef: string;
    expiresAt: Date | null;
  }): Promise<BoundServiceKeyGrant>;
  findById(grantId: string): Promise<BoundServiceKeyGrant | null>;
  revokeGrant(grantId: string, revokedAt: Date): Promise<BoundServiceKeyGrant>;
}

export type DonateServiceKeyOutcome =
  | { ok: true; statusCode: 201; grant: BoundServiceKeyGrant }
  | { ok: false; statusCode: 400 | 401 | 404 | 409; error?: string; errors?: string[] };

export type ListServiceKeysOutcome =
  | { ok: true; statusCode: 200; grants: BoundServiceKeyGrant[] }
  | { ok: false; statusCode: 401 | 404; error: string };

export type RevokeServiceKeyOutcome =
  | { ok: true; statusCode: 200; grant: BoundServiceKeyGrant }
  | { ok: false; statusCode: 401 | 403 | 404; error: string };

const REAL_CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/,
  /\bsk_(live|test)_[A-Za-z0-9]{12,}\b/,
  /\bAIza[0-9A-Za-z_-]{20,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{12,}\b/,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----/,
];

/**
 * Guardrail preventing real API keys or private keys from entering local mock inputs.
 */
export function looksLikeRealCredential(text: string): boolean {
  return REAL_CREDENTIAL_PATTERNS.some((re) => re.test(text));
}

export function resolveEffectiveGrantStatus(
  grant: Pick<BoundServiceKeyGrant, "status" | "revokedAt" | "expiresAt">,
  now: Date = new Date(),
): BoundServiceKeyStatus {
  if (grant.revokedAt || grant.status === "REVOKED") return "REVOKED";
  if (grant.status === "EXHAUSTED") return "EXHAUSTED";
  if (grant.expiresAt && grant.expiresAt.getTime() <= now.getTime()) return "EXPIRED";
  return "ACTIVE";
}

export async function donateBoundServiceKey(params: {
  user: EntitlementUser | null | undefined;
  project: ServiceKeyProjectContext | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  repo: Pick<BoundServiceKeyRepository, "createGrant">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<DonateServiceKeyOutcome> {
  const { user, project, rawBody, config, repo, inviteToken } = params;
  const now = params.now ?? new Date();

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in with an account to donate a bound service key." };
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
      error: `Cannot donate bound service keys to a project in ${project.status} status.`,
    };
  }

  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, statusCode: 400, errors: ["Donation payload must be a JSON object."] };
  }

  const input = rawBody as Record<string, unknown>;
  const errors: string[] = [];

  const serviceName = typeof input.serviceName === "string" ? input.serviceName.trim() : "";
  const scopeSummary = typeof input.scopeSummary === "string" ? input.scopeSummary.trim() : "";
  const quotaLabel = typeof input.quotaLabel === "string" ? input.quotaLabel.trim() : "";

  if (serviceName.length < 2 || serviceName.length > 100) {
    errors.push("serviceName must be between 2 and 100 characters.");
  }
  if (scopeSummary.length < 4 || scopeSummary.length > 300) {
    errors.push("scopeSummary must be between 4 and 300 characters.");
  }
  if (quotaLabel.length < 2 || quotaLabel.length > 120) {
    errors.push("quotaLabel must be between 2 and 120 characters.");
  }

  if (
    looksLikeRealCredential(serviceName) ||
    looksLikeRealCredential(scopeSummary) ||
    looksLikeRealCredential(quotaLabel) ||
    (typeof input.rawKey === "string" && input.rawKey.trim().length > 0)
  ) {
    errors.push(
      "Do not enter real API keys or secrets. Local bound service key donations use synthetic mock grants only.",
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

  const mockKeyRef = `mock_bound_key_${randomBytes(8).toString("hex")}`;
  const grant = await repo.createGrant({
    projectId: project.id,
    donorId: user.id,
    serviceName,
    scopeSummary,
    quotaLabel,
    mockKeyRef,
    expiresAt,
  });

  return { ok: true, statusCode: 201, grant };
}

export async function listProjectServiceKeys(params: {
  user: EntitlementUser | null | undefined;
  project: ServiceKeyProjectContext | null | undefined;
  config: PlatformConfig;
  repo: Pick<BoundServiceKeyRepository, "listByProject">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ListServiceKeysOutcome> {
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

  const rawGrants = await repo.listByProject(project.id);
  const grants = rawGrants.map((g) => ({
    ...g,
    status: resolveEffectiveGrantStatus(g, now),
  }));

  return { ok: true, statusCode: 200, grants };
}

export async function revokeBoundServiceKey(params: {
  user: EntitlementUser | null | undefined;
  project: ServiceKeyProjectContext | null | undefined;
  grantId: string;
  config: PlatformConfig;
  repo: Pick<BoundServiceKeyRepository, "findById" | "revokeGrant">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<RevokeServiceKeyOutcome> {
  const { user, project, grantId, config, repo, inviteToken } = params;
  const now = params.now ?? new Date();

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to revoke a bound service key grant." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    return { ok: false, statusCode: 404, error: "Grant not found." };
  }

  const existing = await repo.findById(grantId);
  if (!existing || existing.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Grant not found." };
  }

  if (!canManageOwnedResource(user, existing.donorId, config)) {
    return { ok: false, statusCode: 403, error: "Only the donor can revoke this bound service key." };
  }

  const revoked = existing.revokedAt ? existing : await repo.revokeGrant(grantId, now);
  return { ok: true, statusCode: 200, grant: { ...revoked, status: "REVOKED" } };
}
