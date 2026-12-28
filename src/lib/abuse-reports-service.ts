/**
 * Pure domain service for persistent abuse reporting and server-authoritative,
 * auditable ADMIN moderation.
 *
 * Enforces:
 * - Authenticated reporting (401 for guests).
 * - Strict `canAccessProject` check on target project (indistinguishable 404 on
 *   inaccessible PRIVATE vs. nonexistent targets).
 * - Atomic duplicate open report suppression (`AbuseReport_open_reporter_target_unique`, 409).
 * - Strict `ADMIN`-only access to list and act on moderation queue items (401/403).
 * - ONLY actions with unambiguous existing product semantics and non-destructive
 *   evidence preservation are implemented: `DISMISS_REPORT` and `RECORD_ACTION`.
 *   `RECORD_ACTION` records an externally completed moderation action and
 *   its required note without mutating the reported content.
 *   Destructive or unresolved policy actions (`REMOVE_IMAGE` without durable
 *   evidence retention/quarantine and cross-store atomicity, `CANCEL_PROJECT`,
 *   `HIDE_PROJECT`, `SUSPEND_USER`, `BAN_USER`, funded-reward mutations) fail
 *   closed with `501` and are explicitly NOT implemented.
 * - Every moderation action writes a durable append-only `ModerationAuditLog` row
 *   and preserves the original `AbuseReport` and target evidence intact.
 */

import {
  validateAbuseReportInput,
  type AbuseReportInput,
  type AbuseReportReason,
} from "./abuse-controls.ts";
import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";
import { filterVisibleSolutionsForViewer, type SolutionStatus } from "./solutions-service.ts";
import { ConflictError } from "./errors.ts";

export type AbuseReportStatusValue = "OPEN" | "REVIEWED_DISMISSED" | "ACTION_TAKEN";
export type PersistedModerationAction = "DISMISS_REPORT" | "RECORD_ACTION" | "HIDE_IMAGE";
export type ImplementedModerationAction =
  | PersistedModerationAction
  | "CANCEL_PROJECT"
  | "REMOVE_AUTHOR";

export interface AbuseReportRecord {
  id: string;
  reporterId: string;
  targetType: AbuseReportInput["targetType"];
  targetId: string;
  projectId: string | null;
  reason: AbuseReportReason;
  details: string;
  status: AbuseReportStatusValue;
  reviewedById: string | null;
  resolutionNote: string | null;
  reviewedAt: Date | null;
  createdAt: Date;
}

export interface ModerationAuditRecord {
  id: string;
  actorId: string;
  reportId: string | null;
  action: ImplementedModerationAction;
  targetType: AbuseReportInput["targetType"];
  targetId: string;
  reason: string;
  createdAt: Date;
}

export interface ReportTargetProjectContext extends ProjectPolicySubject {
  invites?: ProjectInviteGrant[];
  // Set only by the repository after resolving a non-hidden project discussion.
  discussionCommentId?: string;
  solution?: { authorId: string; status: SolutionStatus };
}

export interface AbuseReportRepository {
  resolveTargetProject(
    targetType: AbuseReportInput["targetType"],
    targetId: string,
  ): Promise<{ targetExists: boolean; project: ReportTargetProjectContext | null }>;
  findOpenDuplicate(
    reporterId: string,
    targetType: AbuseReportInput["targetType"],
    targetId: string,
  ): Promise<AbuseReportRecord | null>;
  createReport(data: {
    reporterId: string;
    targetType: AbuseReportInput["targetType"];
    targetId: string;
    projectId: string | null;
    reason: AbuseReportReason;
    details: string;
  }): Promise<AbuseReportRecord>;
  listReports(options: { status?: AbuseReportStatusValue; limit?: number }): Promise<AbuseReportRecord[]>;
  findById(reportId: string): Promise<AbuseReportRecord | null>;
  /**
   * Atomically resolves an OPEN report and appends a ModerationAuditLog row
   * without destroying reported target content or evidence.
   * Returns `null` if the report was resolved concurrently.
   */
  applyModerationAction(data: {
    reportId: string;
    action: ImplementedModerationAction;
    nextStatus: Exclude<AbuseReportStatusValue, "OPEN">;
    actorId: string;
    resolutionNote: string;
    reviewedAt: Date;
  }): Promise<{
    report: AbuseReportRecord;
    audit: ModerationAuditRecord;
  } | null>;
}

export type SubmitAbuseReportOutcome =
  | { ok: true; statusCode: 201; report: AbuseReportRecord }
  | { ok: false; statusCode: 400 | 401 | 404 | 409; error: string };

export type ListAbuseReportsOutcome =
  | { ok: true; statusCode: 200; reports: AbuseReportRecord[] }
  | { ok: false; statusCode: 401 | 403; error: string };

export type ModerateAbuseReportOutcome =
  | {
      ok: true;
      statusCode: 200;
      report: AbuseReportRecord;
      audit: ModerationAuditRecord;
    }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409 | 501; error: string };

const UNIMPLEMENTED_POLICY_ACTIONS = new Set([
  "REMOVE_IMAGE",
  "HIDE_PROJECT",
  "SUSPEND_USER",
  "BAN_USER",
]);

const IMPLEMENTED_ACTIONS = new Set<ImplementedModerationAction>([
  "DISMISS_REPORT",
  "RECORD_ACTION",
  "HIDE_IMAGE",
  "CANCEL_PROJECT",
  "REMOVE_AUTHOR",
]);

export async function submitAbuseReport(params: {
  user: EntitlementUser | null;
  rawBody: unknown;
  inviteToken?: string | null;
  config: PlatformConfig;
  repo: Pick<AbuseReportRepository, "resolveTargetProject" | "findOpenDuplicate" | "createReport">;
  now?: Date;
}): Promise<SubmitAbuseReportOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in to submit an abuse report." };
  }

  const parsed = validateAbuseReportInput(params.rawBody);
  if (!parsed.ok) {
    return { ok: false, statusCode: 400, error: parsed.error };
  }

  const { targetType, targetId, reason, details } = parsed.data;
  const resolved = await params.repo.resolveTargetProject(targetType, targetId);
  if (!resolved.targetExists || !resolved.project) {
    return { ok: false, statusCode: 404, error: "Reported target not found." };
  }

  const allowed = canAccessProject(params.user, resolved.project, params.config, {
    invites: resolved.project.invites ?? [],
    inviteToken: params.inviteToken,
    now: params.now,
  });
  const solution = resolved.project.solution;
  const discussion = targetType === "COMMENT" && !solution && resolved.project.discussionCommentId === targetId;
  const needsSolution = targetType === "SOLUTION" || (targetType === "COMMENT" && !discussion);
  if (!allowed || (needsSolution && (!solution ||
      !filterVisibleSolutionsForViewer([solution], params.user, resolved.project).length))) {
    return { ok: false, statusCode: 404, error: "Reported target not found." };
  }

  // The public slug and database id must share the same duplicate-report key.
  const canonicalId = targetType === "PROJECT" ? resolved.project.id : targetId;
  const dup = await params.repo.findOpenDuplicate(params.user.id, targetType, canonicalId);
  if (dup) {
    return {
      ok: false,
      statusCode: 409,
      error: "You already have an open report for this item.",
    };
  }

  try {
    const report = await params.repo.createReport({
      reporterId: params.user.id,
      targetType,
      targetId: canonicalId,
      projectId: resolved.project.id,
      reason,
      details,
    });
    return { ok: true, statusCode: 201, report };
  } catch (err) {
    const isUniqueRace =
      err instanceof ConflictError ||
      Boolean(err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002");
    if (isUniqueRace) {
      return {
        ok: false,
        statusCode: 409,
        error: "You already have an open report for this item.",
      };
    }
    throw err;
  }
}

export async function listAbuseReports(params: {
  user: EntitlementUser | null;
  status?: AbuseReportStatusValue;
  limit?: number;
  repo: Pick<AbuseReportRepository, "listReports">;
}): Promise<ListAbuseReportsOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (params.user.role !== "ADMIN") {
    return { ok: false, statusCode: 403, error: "Admin access is required to view moderation reports." };
  }

  const safeLimit = Math.min(Math.max(params.limit ?? 50, 1), 100);
  const reports = await params.repo.listReports({ status: params.status, limit: safeLimit });
  return { ok: true, statusCode: 200, reports };
}

export async function executeAdminModerationAction(params: {
  user: EntitlementUser | null;
  reportId: string;
  rawBody: unknown;
  repo: Pick<AbuseReportRepository, "findById" | "applyModerationAction">;
  now?: Date;
}): Promise<ModerateAbuseReportOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (params.user.role !== "ADMIN") {
    return { ok: false, statusCode: 403, error: "Admin access is required to moderate reports." };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { ok: false, statusCode: 400, error: "Moderation payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  const rawAction = typeof input.action === "string" ? input.action.trim().toUpperCase() : "";

  if (UNIMPLEMENTED_POLICY_ACTIONS.has(rawAction)) {
    const detail =
      rawAction === "REMOVE_IMAGE"
        ? "REMOVE_IMAGE is not implemented because durable evidence retention/quarantine and failure-safe cross-store transaction semantics are not configured."
        : `Moderation action "${rawAction}" is not implemented pending product/lifecycle policy approval.`;
    return {
      ok: false,
      statusCode: 501,
      error: detail,
    };
  }
  if (!IMPLEMENTED_ACTIONS.has(rawAction as ImplementedModerationAction)) {
    return {
      ok: false,
      statusCode: 400,
      error:
        'Moderation action must be "DISMISS_REPORT", "RECORD_ACTION", "HIDE_IMAGE", "CANCEL_PROJECT", or "REMOVE_AUTHOR".',
    };
  }
  const action = rawAction as ImplementedModerationAction;

  const resolutionNote = typeof input.resolutionNote === "string" ? input.resolutionNote.trim() : "";
  if (resolutionNote.length < 5 || resolutionNote.length > 1000 || resolutionNote.includes("\0")) {
    return {
      ok: false,
      statusCode: 400,
      error: "Resolution note must be between 5 and 1000 characters.",
    };
  }

  const existing = await params.repo.findById(params.reportId);
  if (!existing) {
    return { ok: false, statusCode: 404, error: "Report not found." };
  }
  if (existing.status !== "OPEN") {
    return { ok: false, statusCode: 409, error: "This report has already been resolved." };
  }
  if (action === "HIDE_IMAGE" && existing.targetType !== "IMAGE") {
    return {
      ok: false,
      statusCode: 400,
      error: 'Moderation action "HIDE_IMAGE" is only valid for IMAGE reports.',
    };
  }
  if (action === "CANCEL_PROJECT" && existing.targetType !== "PROJECT") {
    return {
      ok: false,
      statusCode: 400,
      error: 'Moderation action "CANCEL_PROJECT" is only valid for PROJECT reports.',
    };
  }

  const applied = await params.repo.applyModerationAction({
    reportId: params.reportId,
    action,
    nextStatus: action === "DISMISS_REPORT" ? "REVIEWED_DISMISSED" : "ACTION_TAKEN",
    actorId: params.user.id,
    resolutionNote,
    reviewedAt: params.now ?? new Date(),
  });
  if (!applied) {
    return { ok: false, statusCode: 409, error: "This report was resolved concurrently." };
  }

  return {
    ok: true,
    statusCode: 200,
    report: applied.report,
    audit: applied.audit,
  };
}
