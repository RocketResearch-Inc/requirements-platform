/**
 * Pure domain service for project-level clarifying questions and spec discussion.
 *
 * Security invariants:
 * - Enforces `canAccessProject` on reads, writes, and deletes (indistinguishable 404
 *   for inaccessible PRIVATE projects vs. nonexistent projects).
 * - Requires an authenticated, verified account to post clarifying questions/replies.
 * - Posting is open while the project is `OPEN` or `EVALUATING` (read-only once accepted/cancelled).
 * - Only the comment author, the project requester, or an ADMIN can hide/delete a comment.
 */

import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";

export interface ProjectCommentProjectContext extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
}

export interface ProjectCommentRecord {
  id: string;
  projectId: string;
  authorId: string;
  body: string;
  hiddenAt: Date | null;
  createdAt: Date;
}

export interface ProjectCommentRepository {
  listByProject(projectId: string): Promise<ProjectCommentRecord[]>;
  findById(commentId: string): Promise<ProjectCommentRecord | null>;
  createComment(data: { projectId: string; authorId: string; body: string }): Promise<ProjectCommentRecord>;
  hideComment(commentId: string, hiddenAt: Date): Promise<boolean>;
}

export function validateProjectCommentInput(
  raw: unknown,
): { ok: true; body: string } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Comment payload must be a JSON object." };
  }
  const value = (raw as Record<string, unknown>).body;
  if (typeof value !== "string") {
    return { ok: false, error: "Comment body is required." };
  }
  const trimmed = value.trim();
  if (trimmed.includes("\0")) {
    return { ok: false, error: "Comment body contains invalid characters." };
  }
  if (trimmed.length < 2) {
    return { ok: false, error: "Comment must be at least 2 characters." };
  }
  if (trimmed.length > 2000) {
    return { ok: false, error: "Comment must be 2,000 characters or fewer." };
  }
  return { ok: true, body: trimmed };
}

export function canHideProjectComment(params: {
  user: EntitlementUser | null | undefined;
  projectAuthorId: string;
  commentAuthorId: string;
}): boolean {
  const { user, projectAuthorId, commentAuthorId } = params;
  if (!user) return false;
  return user.role === "ADMIN" || user.id === commentAuthorId || user.id === projectAuthorId;
}

export async function listProjectComments(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectCommentProjectContext | null | undefined;
  config: PlatformConfig;
  repo: Pick<ProjectCommentRepository, "listByProject">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; comments: ProjectCommentRecord[] }
  | { ok: false; statusCode: 404; error: string }
> {
  const { user, project, config, repo, inviteToken, now } = params;
  if (!project || !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  const all = await repo.listByProject(project.id);
  return {
    ok: true,
    statusCode: 200,
    comments: all.filter((c) => c.hiddenAt === null),
  };
}

export async function addProjectComment(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectCommentProjectContext | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  repo: Pick<ProjectCommentRepository, "createComment">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 201; comment: ProjectCommentRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string }
> {
  const { user, project, rawBody, config, repo, inviteToken, now } = params;
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to post a clarifying question or comment." };
  }
  if (!project || !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  if (!user.emailVerified) {
    return { ok: false, statusCode: 403, error: "A verified account email is required to post comments." };
  }
  if (project.status !== "OPEN" && project.status !== "EVALUATING") {
    return {
      ok: false,
      statusCode: 409,
      error: `Discussion is closed because this project is ${project.status}.`,
    };
  }
  const validated = validateProjectCommentInput(rawBody);
  if (!validated.ok) {
    return { ok: false, statusCode: 400, error: validated.error };
  }
  const created = await repo.createComment({
    projectId: project.id,
    authorId: user.id,
    body: validated.body,
  });
  return { ok: true, statusCode: 201, comment: created };
}

export async function deleteProjectComment(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectCommentProjectContext | null | undefined;
  commentId: string;
  config: PlatformConfig;
  repo: Pick<ProjectCommentRepository, "findById" | "hideComment">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200 }
  | { ok: false; statusCode: 401 | 403 | 404; error: string }
> {
  const { user, project, commentId, config, repo, inviteToken, now } = params;
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to remove a comment." };
  }
  if (!project || !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    return { ok: false, statusCode: 404, error: "Comment not found." };
  }
  const comment = await repo.findById(commentId);
  if (!comment || comment.projectId !== project.id || comment.hiddenAt !== null) {
    return { ok: false, statusCode: 404, error: "Comment not found." };
  }
  if (
    !canHideProjectComment({
      user,
      projectAuthorId: project.authorId,
      commentAuthorId: comment.authorId,
    })
  ) {
    return { ok: false, statusCode: 403, error: "You do not have permission to remove this comment." };
  }
  await repo.hideComment(comment.id, now ?? new Date());
  return { ok: true, statusCode: 200 };
}
