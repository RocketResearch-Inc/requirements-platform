/**
 * Pure personal requirement starring / bookmarking service.
 *
 * Stars are strictly personal bookmarks for saving/tracking requirements and
 * NEVER alter organic 1-account = 1-vote community ranking.
 */

import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";

export interface StarProjectContext extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
}

export interface ProjectStarRepository {
  toggleStar(projectId: string, userId: string): Promise<{ starred: boolean; starCount: number }>;
}

export type ToggleStarOutcome =
  | { ok: true; statusCode: 200; starred: boolean; starCount: number }
  | { ok: false; statusCode: 401 | 404; error: string };

export async function toggleProjectStar(params: {
  user: EntitlementUser | null | undefined;
  project: StarProjectContext | null | undefined;
  config: PlatformConfig;
  repo: ProjectStarRepository;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ToggleStarOutcome> {
  const { user, project, config, repo, inviteToken, now } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to star and save requirements." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (
    !canAccessProject(user, project, config, {
      invites: project.invites ?? [],
      inviteToken,
      now,
    })
  ) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const result = await repo.toggleStar(project.id, user.id);
  return {
    ok: true,
    statusCode: 200,
    starred: result.starred,
    starCount: result.starCount,
  };
}
