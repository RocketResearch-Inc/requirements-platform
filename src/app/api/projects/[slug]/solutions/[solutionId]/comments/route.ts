import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { addSolutionComment, type SolutionRepository } from "@/lib/solutions-service";
import { readBoundedJsonBody } from "@/lib/request-body";

interface RouteContext {
  params: Promise<{ slug: string; solutionId: string }>;
}

const prismaCommentRepo: Pick<SolutionRepository, "addComment"> = {
  async addComment(data) {
    return db.solutionComment.create({ data });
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
      { error: "Sign in to comment on a proposed solution." },
      { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "solution-comment",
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

  const outcome = await addSolutionComment({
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
    config,
    repo: prismaCommentRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }

  return NextResponse.json({ comment: outcome.comment }, { status: 201 });
}
