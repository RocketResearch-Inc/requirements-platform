/**
 * Community voting service for public Requirements projects.
 * Enforces:
 * - Authenticated account with verified email
 * - Public, active (OPEN / EVALUATING) projects only
 * - Unauthorized callers probing a PRIVATE project slug receive 404 (no existence leak)
 * - Strictly 1 vote per account per project (toggle semantics)
 * - Clean 409/403 mapping when concurrent status or visibility changes occur in DB tx
 */

import { loadConfig, type PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canVoteOnProject,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";
import { ConflictError, ForbiddenStateError } from "./errors.ts";

export interface VoteToggleResult {
  voted: boolean;
  voteCount: number;
}

export interface ProjectVoteRepository {
  toggleVote(userId: string, projectId: string): Promise<VoteToggleResult>;
}

export interface VoteProjectSubject extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
}

export type ToggleVoteOutcome =
  | { ok: true; statusCode: 200; voted: boolean; voteCount: number }
  | { ok: false; statusCode: 401 | 403 | 404 | 409; error: string };

const DEFAULT_HOSTED_BROWSE_CONFIG: PlatformConfig = loadConfig({ PLATFORM_MODE: "hosted" });

export async function toggleProjectVote(params: {
  user: EntitlementUser | null | undefined;
  project: VoteProjectSubject | null | undefined;
  repo: ProjectVoteRepository;
  config?: PlatformConfig;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ToggleVoteOutcome> {
  const { user, project, repo, inviteToken, now } = params;
  const config = params.config ?? DEFAULT_HOSTED_BROWSE_CONFIG;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in with an account to vote on public projects." };
  }

  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (project.visibility !== "PUBLIC") {
    const hasPrivateAccess = canAccessProject(user, project, config, {
      invites: project.invites ?? [],
      inviteToken,
      now,
    });
    if (!hasPrivateAccess) {
      return { ok: false, statusCode: 404, error: "Project not found." };
    }
    return {
      ok: false,
      statusCode: 403,
      error: "Private projects are excluded from community voting.",
    };
  }

  if (!user.emailVerified) {
    return {
      ok: false,
      statusCode: 403,
      error: "Verify your email address before voting on community rankings.",
    };
  }

  if (!canVoteOnProject(user, project)) {
    return {
      ok: false,
      statusCode: 403,
      error: `Voting is closed for projects in ${project.status} status.`,
    };
  }

  try {
    const result = await repo.toggleVote(user.id, project.id);
    return {
      ok: true,
      statusCode: 200,
      voted: result.voted,
      voteCount: result.voteCount,
    };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { ok: false, statusCode: 409, error: err.message };
    }
    if (err instanceof ForbiddenStateError) {
      return { ok: false, statusCode: 403, error: err.message };
    }
    throw err;
  }
}
