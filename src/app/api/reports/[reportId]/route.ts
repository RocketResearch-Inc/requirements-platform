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

      const audit = await tx.moderationAuditLog.create({
        data: {
          actorId,
          reportId: report.id,
          action,
          targetType: report.targetType,
          targetId: report.targetId,
          reason: resolutionNote,
        },
      });

      return { report, audit };
    });
  },
};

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
}
