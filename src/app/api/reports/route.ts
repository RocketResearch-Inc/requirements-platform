import { readModerationBody } from "@/lib/moderation-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import {
  listAbuseReports,
  submitAbuseReport,
  type AbuseReportRepository,
  type AbuseReportStatusValue,
  type ReportTargetProjectContext,
} from "@/lib/abuse-reports-service";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

const PROJECT_POLICY_SELECT = {
  id: true, authorId: true, visibility: true, status: true,
  invites: {
    select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
  },
  acceptedSolution: { select: { authorId: true } },
} as const;

function toPolicyContext(project: {
  id: string;
  authorId: string;
  visibility: "PUBLIC" | "PRIVATE";
  status: "DRAFT" | "OPEN" | "EVALUATING" | "ACCEPTED" | "CANCELLED";
  acceptedSolution: { authorId: string } | null;
  invites: Array<{
    invitedUserId: string | null;
    email: string | null;
    token: string;
    expiresAt: Date | null;
    revokedAt: Date | null;
  }>;
}): ReportTargetProjectContext {
  return {
    id: project.id,
    authorId: project.authorId,
    visibility: project.visibility,
    status: project.status,
    acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
    invites: project.invites,
  };
}

const prismaAbuseReportRepo: Pick<
  AbuseReportRepository,
  "resolveTargetProject" | "findOpenDuplicate" | "createReport" | "listReports"
> = {
  async resolveTargetProject(targetType, targetId) {
    if (targetType === "PROJECT") {
      const project = await db.project.findUnique({ where: { id: targetId }, select: PROJECT_POLICY_SELECT })
        ?? await db.project.findUnique({ where: { slug: targetId }, select: PROJECT_POLICY_SELECT });
      return project
        ? { targetExists: true, project: toPolicyContext(project) }
        : { targetExists: false, project: null };
    }
    if (targetType === "SOLUTION" || targetType === "COMMENT") {
      const select = { authorId: true, status: true, project: { select: PROJECT_POLICY_SELECT } } as const;
      const solution = targetType === "SOLUTION"
        ? await db.solution.findUnique({ where: { id: targetId }, select })
        : (await db.solutionComment.findUnique({
            where: { id: targetId }, select: { solution: { select } },
          }))?.solution;
      if (solution) {
        return {
          targetExists: true,
          project: {
            ...toPolicyContext(solution.project),
            solution: { authorId: solution.authorId, status: solution.status },
          },
        };
      }
      if (targetType === "COMMENT") {
        const projectComment = await db.projectComment.findUnique({
          where: { id: targetId },
          select: { hiddenAt: true, project: { select: PROJECT_POLICY_SELECT } },
        });
        if (projectComment && !projectComment.hiddenAt) {
          return {
            targetExists: true,
            project: { ...toPolicyContext(projectComment.project), discussionCommentId: targetId },
          };
        }
      }
      return { targetExists: false, project: null };
    }
    if (targetType === "IMAGE") {
      const image = await db.projectImage.findUnique({
        where: { id: targetId },
        select: { project: { select: PROJECT_POLICY_SELECT } },
      });
      return image
        ? { targetExists: true, project: toPolicyContext(image.project) }
        : { targetExists: false, project: null };
    }
    const pledge = await db.servicePledge.findUnique({
      where: { id: targetId },
      select: { project: { select: PROJECT_POLICY_SELECT } },
    });
    return pledge
      ? { targetExists: true, project: toPolicyContext(pledge.project) }
      : { targetExists: false, project: null };
  },

  async findOpenDuplicate(reporterId, targetType, targetId) {
    return db.abuseReport.findFirst({
      where: { reporterId, targetType, targetId, status: "OPEN" },
    });
  },

  async createReport(data) {
    return db.abuseReport.create({ data });
  },

  async listReports({ status, limit }) {
    return db.abuseReport.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: "desc" },
      take: limit ?? 50,
    });
  },
};

export async function GET(request: Request) {
  const user = await getCurrentEntitlementUser();
  const url = new URL(request.url);
  const rawStatus = url.searchParams.get("status")?.toUpperCase();
  const status: AbuseReportStatusValue | undefined =
    rawStatus === "OPEN" || rawStatus === "REVIEWED_DISMISSED" || rawStatus === "ACTION_TAKEN"
      ? rawStatus
      : undefined;

  const outcome = await listAbuseReports({
    user,
    status,
    repo: prismaAbuseReportRepo,
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }
  return Response.json({ reports: outcome.reports }, { status: 200, headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json(
      { error: "Sign in to submit an abuse report." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const rateLimited = await enforceWriteRateLimit({
    bucket: "abuse-report",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (rateLimited) return rateLimited;

  const payload = await readModerationBody(request);
  if (!payload.ok) {
    return Response.json({ error: payload.error }, { status: payload.status, headers: NO_STORE_HEADERS });
  }
  const rawBody = payload.value;

  const inviteToken = !config.restrictedBeta && rawBody && typeof rawBody === "object" &&
    "inviteToken" in rawBody && typeof rawBody.inviteToken === "string" ? rawBody.inviteToken : null;
  const outcome = await submitAbuseReport({
    user,
    rawBody,
    inviteToken,
    config,
    repo: prismaAbuseReportRepo,
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }
  return Response.json(
    {
      report: {
        id: outcome.report.id,
        targetType: outcome.report.targetType,
        targetId: outcome.report.targetId,
        reason: outcome.report.reason,
        status: outcome.report.status,
        createdAt: outcome.report.createdAt,
      },
    },
    { status: 201, headers: NO_STORE_HEADERS },
  );
}
