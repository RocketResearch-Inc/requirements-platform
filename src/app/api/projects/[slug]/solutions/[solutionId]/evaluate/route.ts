import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { ConflictError } from "@/lib/errors";
import { evaluateSolution, type SolutionRepository } from "@/lib/solutions-service";
import { dispatchActivityNotification } from "@/lib/activity-email-notifications";
import { readBoundedJsonBody } from "@/lib/request-body";

interface RouteContext {
  params: Promise<{ slug: string; solutionId: string }>;
}

const prismaEvaluateRepo: Pick<SolutionRepository, "evaluateSolution"> = {
  async evaluateSolution({
    projectId,
    solutionId,
    nextSolutionStatus,
    nextProjectStatus,
    acceptWinner,
    comment,
  }) {
    return db.$transaction(async (tx) => {
      // Serialize evaluations before touching either proposal. Otherwise two
      // acceptances can each hold a solution lock needed by the other.
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Project" WHERE id = ${projectId} AND status IN ('OPEN', 'EVALUATING')
        FOR NO KEY UPDATE
      `;
      if (!locked.length) throw new ConflictError("Project has already been accepted or closed concurrently.");

      // 1. Atomic compare-and-swap on the target solution: must belong to project and not be WITHDRAWN.
      const claimedSolution = await tx.solution.updateMany({
        where: {
          id: solutionId,
          projectId,
          status: { not: "WITHDRAWN" },
        },
        data: { status: nextSolutionStatus },
      });

      if (claimedSolution.count === 0) {
        throw new ConflictError("Solution was withdrawn or no longer exists.");
      }

      // 2. Atomic compare-and-swap on the project: prevents concurrent double-accept races.
      if (nextProjectStatus) {
        const claimedProject = await tx.project.updateMany({
          where: {
            id: projectId,
            status: { in: ["OPEN", "EVALUATING"] },
            ...(acceptWinner ? { acceptedSolutionId: null } : {}),
          },
          data: {
            status: nextProjectStatus,
            ...(acceptWinner ? { acceptedSolutionId: solutionId, featuredUntil: null } : {}),
          },
        });

        if (claimedProject.count === 0) {
          throw new ConflictError("Project has already been accepted or closed concurrently.");
        }
      }

      if (acceptWinner) {
        await tx.solution.updateMany({
          where: {
            projectId,
            id: { not: solutionId },
            status: { in: ["SUBMITTED", "SHORTLISTED", "CHANGES_REQUESTED"] },
          },
          data: { status: "REJECTED" },
        });
      }

      if (comment) {
        await tx.solutionComment.create({
          data: {
            solutionId,
            authorId: comment.authorId,
            body: comment.body,
          },
        });
      }

      return tx.solution.findUniqueOrThrow({
        where: { id: solutionId },
        include: {
          responses: true,
          comments: { orderBy: { createdAt: "asc" } },
        },
      });
    });
  },
};

export async function POST(request: Request, context: RouteContext) {
  const { slug, solutionId } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to evaluate proposed solutions." },
      { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "solution-evaluate",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 32 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const body = parsed.value;

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      requirements: { select: { id: true } },
      bounty: { select: { status: true } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
    },
  });

  const solution = project
    ? await db.solution.findUnique({
        where: { id: solutionId },
        include: { responses: true, author: { select: { email: true } } },
      })
    : null;

  const outcome = await evaluateSolution({
    user,
    project: project
      ? {
          id: project.id,
          authorId: project.authorId,
          visibility: project.visibility,
          status: project.status,
          acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
          requirementIds: project.requirements.map((r) => r.id),
          invites: project.invites,
          hasFundedBounty: project.bounty?.status === "FUNDED",
        }
      : null,
    solution,
    rawBody: body,
    repo: prismaEvaluateRepo,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }

  const nextStatus = outcome.solution.status;
  const evaluationComment =
    project?.visibility === "PUBLIC" &&
    body &&
    typeof body === "object" &&
    typeof (body as Record<string, unknown>).comment === "string"
      ? (body as Record<string, unknown>).comment as string
      : undefined;
  if (
    project &&
    solution?.author?.email &&
    (nextStatus === "SHORTLISTED" || nextStatus === "CHANGES_REQUESTED" || nextStatus === "ACCEPTED")
  ) {
    void dispatchActivityNotification({
      kind: "SOLUTION_EVALUATED",
      recipientEmail: solution.author.email,
      appName: config.appName,
      appUrl: config.appUrl,
      projectVisibility: project.visibility,
      projectTitle: project.title,
      projectSlug: project.slug,
      nextStatus,
      evaluationComment,
    }).catch(() => undefined);
  }

  return NextResponse.json({
    solution: outcome.solution,
    projectAccepted: outcome.projectAccepted,
    bountyPayoutStatus: outcome.bountyPayoutStatus,
  });
}
