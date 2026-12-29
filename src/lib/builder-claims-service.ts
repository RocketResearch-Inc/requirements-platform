/**
 * Pure domain service for non-exclusive "Building Now" intent signals on
 * OPEN / EVALUATING project specs.
 *
 * Security invariants:
 * - Enforces `canAccessProject` on reads, upserts, and deletes (indistinguishable
 *   404 for inaccessible PRIVATE projects vs. nonexistent projects).
 * - Requires an authenticated, verified account that is NOT the project requester.
 * - Non-exclusive: multiple builders may signal active work concurrently.
 */

import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";

export interface BuilderClaimProjectContext extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
}

export interface BuilderClaimRecord {
  userId: string;
  projectId: string;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface BuilderClaimRepository {
  listByProject(projectId: string): Promise<BuilderClaimRecord[]>;
  upsertClaim(data: { projectId: string; userId: string; note: string | null }): Promise<BuilderClaimRecord>;
  deleteClaim(projectId: string, userId: string): Promise<boolean>;
}

export function validateBuilderClaimInput(
  raw: unknown,
): { ok: true; note: string | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, note: null };
  }
  if (typeof raw !== "object") {
    return { ok: false, error: "Claim payload must be a JSON object." };
  }
  const value = (raw as Record<string, unknown>).note;
  if (value === undefined || value === null || value === "") {
    return { ok: true, note: null };
  }
  if (typeof value !== "string") {
    return { ok: false, error: "Build status note must be a string." };
  }
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (trimmed.includes("\0")) {
    return { ok: false, error: "Build status note contains invalid characters." };
  }
  if (trimmed.length > 160) {
    return { ok: false, error: "Build status note must be 160 characters or fewer." };
  }
  return { ok: true, note: trimmed || null };
}

export async function listBuilderClaims(params: {
  user: EntitlementUser | null | undefined;
  project: BuilderClaimProjectContext | null | undefined;
  config: PlatformConfig;
  repo: Pick<BuilderClaimRepository, "listByProject">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; claims: BuilderClaimRecord[] }
  | { ok: false; statusCode: 404; error: string }
> {
  const { user, project, config, repo, inviteToken, now } = params;
  if (!project || !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  const claims = await repo.listByProject(project.id);
  return { ok: true, statusCode: 200, claims };
}

export async function setBuilderClaim(params: {
  user: EntitlementUser | null | undefined;
  project: BuilderClaimProjectContext | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  repo: Pick<BuilderClaimRepository, "upsertClaim">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; claim: BuilderClaimRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string }
> {
  const { user, project, rawBody, config, repo, inviteToken, now } = params;
  if (!project || !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to mark that you are building this spec." };
  }
  if (!user.emailVerified) {
    return { ok: false, statusCode: 403, error: "A verified account email is required to signal building intent." };
  }
  if (user.id === project.authorId) {
    return { ok: false, statusCode: 403, error: "Project requesters cannot claim their own spec as a builder." };
  }
  if (project.status !== "OPEN" && project.status !== "EVALUATING") {
    return {
      ok: false,
      statusCode: 409,
      error: `Cannot signal active work because this project is ${project.status}.`,
    };
  }
  const validated = validateBuilderClaimInput(rawBody);
  if (!validated.ok) {
    return { ok: false, statusCode: 400, error: validated.error };
  }
  const claim = await repo.upsertClaim({
    projectId: project.id,
    userId: user.id,
    note: validated.note,
  });
  return { ok: true, statusCode: 200, claim };
}

export async function clearBuilderClaim(params: {
  user: EntitlementUser | null | undefined;
  project: BuilderClaimProjectContext | null | undefined;
  config: PlatformConfig;
  repo: Pick<BuilderClaimRepository, "deleteClaim">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200 }
  | { ok: false; statusCode: 401 | 404; error: string }
> {
  const { user, project, config, repo, inviteToken, now } = params;
  if (!project || !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to update your building status." };
  }
  await repo.deleteClaim(project.id, user.id);
  return { ok: true, statusCode: 200 };
}
