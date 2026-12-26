import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { ConflictError } from "@/lib/errors";
import { reviseSolution, type SolutionRepository } from "@/lib/solutions-service";
import { readBoundedJsonBody } from "@/lib/request-body";

interface RouteContext {
  params: Promise<{ slug: string; solutionId: string }>;
}

const prismaUpdateSolutionRepo: Pick<SolutionRepository, "updateSolution"> = {
  async updateSolution(solutionId, data) {
    return db.$transaction(async (tx) => {
      const existing = await tx.solution.findUnique({
        where: { id: solutionId },
        select: {
          status: true,
          project: { select: { status: true } },
        },
      });

      if (!existing || (existing.project.status !== "OPEN" && existing.project.status !== "EVALUATING")) {
        throw new ConflictError("Cannot modify solutions because this project is no longer open.");
      }

      const allowedStatuses = data.withdraw
        ? ["SUBMITTED", "SHORTLISTED", "CHANGES_REQUESTED", "REJECTED"]
        : ["SUBMITTED", "CHANGES_REQUESTED"];

      const guarded = await tx.solution.updateMany({
        where: {
          id: solutionId,
          status: { in: allowedStatuses as Array<"SUBMITTED" | "SHORTLISTED" | "CHANGES_REQUESTED" | "REJECTED"> },
        },
        data: {
          updatedAt: new Date(),
          ...(data.summary !== undefined ? { summary: data.summary } : {}),
          ...(data.approach !== undefined ? { approach: data.approach } : {}),
          ...(data.deliverableUrl !== undefined ? { deliverableUrl: data.deliverableUrl } : {}),
          ...(data.repositoryUrl !== undefined ? { repositoryUrl: data.repositoryUrl } : {}),
          ...(data.deliverableNotes !== undefined ? { deliverableNotes: data.deliverableNotes } : {}),
          ...(data.nextStatus ? { status: data.nextStatus } : {}),
        },
      });

      if (guarded.count === 0) {
        throw new ConflictError("Solution status changed concurrently and can no longer be modified.");
      }

      if (data.responses) {
        await tx.solutionRequirementResponse.deleteMany({ where: { solutionId } });
        if (data.responses.length > 0) {
          await tx.solutionRequirementResponse.createMany({
            data: data.responses.map((r) => ({
              solutionId,
              requirementItemId: r.requirementItemId,
              status: r.status,
              notes: r.notes,
            })),
          });
        }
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

export async function PATCH(request: Request, context: RouteContext) {
  const { slug, solutionId } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to update your proposed solution." },
      { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "solution-revise",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 128 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const body = parsed.value;

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      requirements: { select: { id: true } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
    },
  });

  const solution = project
    ? await db.solution.findUnique({
        where: { id: solutionId },
        include: { responses: true },
      })
    : null;

  const outcome = await reviseSolution({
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
        }
      : null,
    solution,
    rawBody: body,
    repo: prismaUpdateSolutionRepo,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }

  return NextResponse.json({ solution: outcome.solution });
}
