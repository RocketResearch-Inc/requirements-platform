import { readModerationBody } from "@/lib/moderation-body";
import {
  executeAdminModerationAction,
  type AbuseReportRepository,
} from "@/lib/abuse-reports-service";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

interface RouteContext {
  params: Promise<{ reportId: string }>;
}

const prismaModerationRepo: Pick<AbuseReportRepository, "findById" | "applyModerationAction"> = {
  async findById(reportId) {
    return db.abuseReport.findUnique({ where: { id: reportId } });
  },

  async applyModerationAction({ reportId, action, nextStatus, actorId, resolutionNote, reviewedAt }) {
    return db.$transaction(async (tx) => {
      const updated = await tx.abuseReport.updateMany({
        where: { id: reportId, status: "OPEN" },
        data: {
          status: nextStatus,
          reviewedById: actorId,
          resolutionNote,
          reviewedAt,
        },
      });
      if (updated.count === 0) return null;

      const report = await tx.abuseReport.findUniqueOrThrow({ where: { id: reportId } });

      if (action === "HIDE_IMAGE" && report.targetType === "IMAGE") {
        await tx.projectImage.updateMany({
          where: { id: report.targetId, hiddenAt: null },
          data: {
            hiddenAt: reviewedAt,
            hiddenById: actorId,
            hiddenReason: resolutionNote,
          },
        });
      }

      if (action === "CANCEL_PROJECT" && report.targetType === "PROJECT") {
        await tx.project.updateMany({
          where: {
            id: report.targetId,
            status: { in: ["DRAFT", "OPEN", "EVALUATING"] },
            OR: [{ bounty: null }, { bounty: { status: { not: "FUNDED" } } }],
          },
          data: {
            status: "CANCELLED",
            featuredUntil: null,
          },
        });
      }

      if (action === "REMOVE_AUTHOR") {
        let targetUserId: string | null = null;
        if (report.targetType === "PROJECT") {
          targetUserId = (await tx.project.findUnique({ where: { id: report.targetId }, select: { authorId: true } }))?.authorId ?? null;
        } else if (report.targetType === "SOLUTION") {
          targetUserId = (await tx.solution.findUnique({ where: { id: report.targetId }, select: { authorId: true } }))?.authorId ?? null;
        } else if (report.targetType === "COMMENT") {
          targetUserId =
            (await tx.solutionComment.findUnique({ where: { id: report.targetId }, select: { authorId: true } }))?.authorId ??
            (await tx.projectComment.findUnique({ where: { id: report.targetId }, select: { authorId: true } }))?.authorId ??
            null;
        } else if (report.targetType === "IMAGE") {
          targetUserId = (await tx.projectImage.findUnique({ where: { id: report.targetId }, select: { uploadedById: true } }))?.uploadedById ?? null;
        } else if (report.targetType === "PLEDGE") {
          targetUserId = (await tx.servicePledge.findUnique({ where: { id: report.targetId }, select: { donorId: true } }))?.donorId ?? null;
        }
        if (targetUserId && targetUserId !== actorId) {
          const targetUser = await tx.user.findUnique({ where: { id: targetUserId }, select: { role: true } });
          if (targetUser && targetUser.role !== "ADMIN") {
            await tx.betaRemoval.upsert({
              where: { userId: targetUserId },
              create: { userId: targetUserId, requestedAt: reviewedAt, revokedAt: reviewedAt },
              update: { revokedAt: reviewedAt },
            });
            await tx.session.deleteMany({ where: { userId: targetUserId } });
          }
        }
      }

      const persistedAction =
        action === "DISMISS_REPORT" || action === "HIDE_IMAGE" ? action : "RECORD_ACTION";
      const auditReason =
        action === "CANCEL_PROJECT" || action === "REMOVE_AUTHOR"
          ? `[${action}] ${resolutionNote}`
          : resolutionNote;

      const audit = await tx.moderationAuditLog.create({
        data: {
          actorId,
          reportId: report.id,
          action: persistedAction,
          targetType: report.targetType,
          targetId: report.targetId,
          reason: auditReason,
        },
      });

      return { report, audit };
    });
  },
};

function isPostgresPermissionDenied(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (err.code === "42501" || err.meta?.code === "42501") return true;
  if (typeof err.message === "string" && /42501|permission denied/i.test(err.message)) return true;
  return false;
}

export async function PATCH(request: Request, context: RouteContext) {
  const { reportId } = await context.params;
  const user = await getCurrentEntitlementUser();

  if (!user) {
    return Response.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (user.role !== "ADMIN") {
    return Response.json(
      { error: "Admin access is required to moderate reports." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "moderation-action",
    request,
    userId: user.id,
    trustedProxyMode: getConfig().trustedProxyMode,
  });
  if (limited) return limited;

  const payload = await readModerationBody(request);
  if (!payload.ok) {
    return Response.json({ error: payload.error }, { status: payload.status, headers: NO_STORE_HEADERS });
  }
  const rawBody = payload.value;

  try {
    const outcome = await executeAdminModerationAction({
      user,
      reportId,
      rawBody,
      repo: prismaModerationRepo,
    });

    if (!outcome.ok) {
      return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
    }
    return Response.json(
      {
        report: outcome.report,
        audit: outcome.audit,
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    if (isPostgresPermissionDenied(err)) {
      return Response.json(
        {
          error:
            "This moderation action requires operator-level database access on this deployment. Complete the removal via the operator runbook and use 'Record completed action'.",
        },
        { status: 501, headers: NO_STORE_HEADERS },
      );
    }
    throw err;
  }
}
