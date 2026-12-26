/**
 * Private project invite management service.
 * Available to ALL account holders (Free and Official) who own a PRIVATE project.
 * Supports:
 * - Invite-by-email (also resolves existing userId when present)
 * - Revocable cryptographic share links (?invite=<token>)
 * - Optional expiration window (1–365 days)
 * - Revocation checked on subsequent reads
 * - Self-enrollment uses the separate pending claim service instead
 */

import {
  canAccessProject,
  canManageOwnedResource,
  isAdmittedAccount,
  isEmailAllowedForInstance,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";
import { getConfig, type PlatformConfig } from "./config.ts";
import { randomBytes } from "node:crypto";
import { validateCreateInviteInput } from "./validation.ts";

export interface ProjectInviteRecord {
  id: string;
  projectId: string;
  createdById: string;
  email: string | null;
  invitedUserId: string | null;
  token: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface ProjectInviteRepository {
  findUserIdByEmail(email: string): Promise<string | null>;
  findUserByUsername?(username: string): Promise<{ id: string; email: string } | null>;
  listInvites(projectId: string): Promise<ProjectInviteRecord[]>;
  createInvite(data: {
    projectId: string;
    createdById: string;
    email: string | null;
    invitedUserId: string | null;
    token: string;
    expiresAt: Date | null;
  }): Promise<ProjectInviteRecord>;
  findInviteById(inviteId: string): Promise<ProjectInviteRecord | null>;
  revokeInvite(inviteId: string, revokedAt: Date): Promise<ProjectInviteRecord>;
}

export interface InviteProjectSubject extends ProjectPolicySubject {
  slug: string;
  invites?: ProjectInviteGrant[];
}

export type CreateInviteOutcome =
  | { ok: true; statusCode: 201; invite: ProjectInviteRecord; sharePath: string }
  | { ok: false; statusCode: 400 | 401 | 403 | 404; error?: string; errors?: string[] };

export type ListInvitesOutcome =
  | { ok: true; statusCode: 200; invites: Array<ProjectInviteRecord & { sharePath: string }> }
  | { ok: false; statusCode: 401 | 403 | 404; error: string };

export type RevokeInviteOutcome =
  | { ok: true; statusCode: 200; invite: ProjectInviteRecord }
  | { ok: false; statusCode: 401 | 403 | 404; error: string };


function canEnterInviteManagement(
  user: EntitlementUser | null | undefined,
  config: PlatformConfig,
): user is EntitlementUser {
  return Boolean(user && (!config.restrictedBeta || isAdmittedAccount(user, config)));
}

function unauthorizedInviteStatus(
  user: EntitlementUser,
  project: InviteProjectSubject,
  config: PlatformConfig,
): 403 | 404 {
  if (project.visibility === "PRIVATE") {
    const hasAccess = canAccessProject(user, project, config, { invites: project.invites ?? [] });
    if (!hasAccess) return 404;
  }
  return 403;
}

export function buildInviteSharePath(slug: string, token: string, restrictedBeta = false): string {
  if (restrictedBeta) return `/projects/${encodeURIComponent(slug)}`;
  return `/projects/${encodeURIComponent(slug)}?invite=${encodeURIComponent(token)}`;
}

export async function listProjectInvites(params: {
  user: EntitlementUser | null | undefined;
  project: InviteProjectSubject | null | undefined;
  repo: ProjectInviteRepository;
  config?: PlatformConfig;
}): Promise<ListInvitesOutcome> {
  const { user, project, repo } = params;
  const config = params.config ?? getConfig();
  if (!canEnterInviteManagement(user, config)) {
    return { ok: false, statusCode: 401, error: "Sign in to manage project invites." };
  }
  if (!project) return { ok: false, statusCode: 404, error: "Project not found." };
  if (!canManageOwnedResource(user, project.authorId, config)) {
    const statusCode = unauthorizedInviteStatus(user, project, config);
    return {
      ok: false,
      statusCode,
      error: statusCode === 404 ? "Project not found." : "Only the project author can view private invites.",
    };
  }

  const invites = await repo.listInvites(project.id);
  return {
    ok: true,
    statusCode: 200,
    invites: invites.map((inv) => ({
      ...inv,
      sharePath: buildInviteSharePath(project.slug, inv.token, config.restrictedBeta),
    })),
  };
}

export async function createProjectInvite(params: {
  user: EntitlementUser | null | undefined;
  project: InviteProjectSubject | null | undefined;
  rawBody: unknown;
  repo: ProjectInviteRepository;
  config?: PlatformConfig;
  now?: Date;
}): Promise<CreateInviteOutcome> {
  const { user, project, rawBody, repo } = params;
  const config = params.config ?? getConfig();

  if (!canEnterInviteManagement(user, config)) {
    return { ok: false, statusCode: 401, error: "Sign in to create private project invites." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  if (!canManageOwnedResource(user, project.authorId, config)) {
    const statusCode = unauthorizedInviteStatus(user, project, config);
    return {
      ok: false,
      statusCode,
      error: statusCode === 404 ? "Project not found." : "Only the project author can invite collaborators.",
    };
  }
  if (project.visibility !== "PRIVATE") {
    return {
      ok: false,
      statusCode: 400,
      error: "Switch project visibility to PRIVATE before creating private invites.",
    };
  }

  const validation = validateCreateInviteInput(rawBody);
  if (!validation.ok) {
    return { ok: false, statusCode: 400, errors: validation.errors };
  }

  let email = validation.data.email ?? null;
  let invitedUserId: string | null = null;

  if (validation.data.username) {
    if (!repo.findUserByUsername) {
      return { ok: false, statusCode: 400, error: "Inviting by @username is not supported here." };
    }
    const found = await repo.findUserByUsername(validation.data.username);
    if (!found) {
      return { ok: false, statusCode: 404, error: `No member found with username @${validation.data.username}.` };
    }
    if (found.id === user.id) {
      return { ok: false, statusCode: 400, error: "You already own this project." };
    }
    invitedUserId = found.id;
    email = found.email.trim().toLowerCase();
  }

  if (email && email === user.email.trim().toLowerCase()) {
    return { ok: false, statusCode: 400, error: "You already own this project." };
  }

  if (config.restrictedBeta && (!email || !isEmailAllowedForInstance(email, config))) {
    return {
      ok: false,
      statusCode: 400,
      error: config.selfEnrollBeta
        ? "Enter a recipient email address or @username."
        : "Enter an eligible Google account email address.",
    };
  }

  const now = params.now ?? new Date();
  if (!invitedUserId && email) {
    invitedUserId = await repo.findUserIdByEmail(email);
  }
  const days = validation.data.expiresInDays;
  const expiresAt = days ? new Date(now.getTime() + days * 86400000) : null;
  const invite = await repo.createInvite({
    projectId: project.id, createdById: user.id, email, invitedUserId,
    token: generateInviteToken(), expiresAt,
  });

  return {
    ok: true,
    statusCode: 201,
    invite,
    sharePath: buildInviteSharePath(project.slug, invite.token, config.restrictedBeta),
  };
}

export async function revokeProjectInvite(params: {
  user: EntitlementUser | null | undefined;
  project: InviteProjectSubject | null | undefined;
  inviteId: string;
  repo: ProjectInviteRepository;
  config?: PlatformConfig;
  now?: Date;
}): Promise<RevokeInviteOutcome> {
  const { user, project, inviteId, repo } = params;
  const config = params.config ?? getConfig();

  if (!canEnterInviteManagement(user, config)) {
    return { ok: false, statusCode: 401, error: "Sign in to revoke invites." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  if (!canManageOwnedResource(user, project.authorId, config)) {
    const statusCode = unauthorizedInviteStatus(user, project, config);
    return {
      ok: false,
      statusCode,
      error: statusCode === 404 ? "Project not found." : "Only the project author can revoke invites.",
    };
  }

  const existing = await repo.findInviteById(inviteId);
  if (!existing || existing.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Invite not found." };
  }

  const revoked = existing.revokedAt
    ? existing
    : await repo.revokeInvite(inviteId, params.now ?? new Date());

  return { ok: true, statusCode: 200, invite: revoked };
}

/** Generates a 256-bit cryptographically random URL-safe token for private project invites. */
export function generateInviteToken(): string {
  return randomBytes(32).toString("base64url");
}
