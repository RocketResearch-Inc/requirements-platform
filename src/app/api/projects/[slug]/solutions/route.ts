import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { ConflictError } from "@/lib/errors";
import {
  listProjectSolutions,
  submitSolution,
  type SolutionRepository,
} from "@/lib/solutions-service";
import { dispatchActivityNotification } from "@/lib/activity-email-notifications";
import { readBoundedJsonBody } from "@/lib/request-body";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

const prismaSolutionRepo: Pick<SolutionRepository, "listByProject" | "createSolution"> = {
  async listByProject(projectId) {
    return db.solution.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      include: {
        responses: true,
        comments: { orderBy: { createdAt: "asc" } },
      },
    });
  },
  async createSolution({ projectId, authorId, input }) {
    return db.$transaction(async (tx) => {
      // Atomic guard: always set status="EVALUATING" (never empty data: {}) so Postgres
      // acquires a row lock and rejects submissions if project was concurrently accepted/cancelled.
      const claimed = await tx.project.updateMany({
        where: {
          id: projectId,
          status: { in: ["OPEN", "EVALUATING"] },
        },
        data: { status: "EVALUATING" },
      });

      if (claimed.count === 0) {
        throw new ConflictError("This project is no longer accepting proposed solutions.");
      }

      return tx.solution.create({
        data: {
          projectId,
          authorId,
          summary: input.summary,
          approach: input.approach,
          deliverableUrl: input.deliverableUrl,
          repositoryUrl: input.repositoryUrl,
          deliverableNotes: input.deliverableNotes,
          status: "SUBMITTED",
          responses: {
            create: input.responses.map((r) => ({
              requirementItemId: r.requirementItemId,
              status: r.status,
              notes: r.notes,
            })),
          },
        },
        include: {
          responses: true,
          comments: { orderBy: { createdAt: "asc" } },
        },
      });
    });
  },
};

async function loadProjectContext(slug: string) {
  const project = await db.project.findUnique({
    where: { slug },
    include: {
      author: { select: { email: true } },
      requirements: { select: { id: true } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
      bounty: { select: { status: true } },
    },
  });

  if (!project) return null;
  return {
    id: project.id,
    slug: project.slug,
    title: project.title,
    authorId: project.authorId,
    authorEmail: project.author?.email ?? null,
    visibility: project.visibility,
    status: project.status,
    acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
    requirementIds: project.requirements.map((r) => r.id),
    invites: project.invites,
    hasFundedBounty: project.bounty?.status === "FUNDED",
  };
}

export async function GET(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  const project = await loadProjectContext(slug);

  const outcome = await listProjectSolutions({
    user,
    project,
    config,
    repo: prismaSolutionRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json({ solutions: outcome.solutions }, { headers: NO_STORE_HEADERS });
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in with an account to propose a solution." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "solution-submit",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 128 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status, headers: NO_STORE_HEADERS });
  }
  const body = parsed.value;

  const project = await loadProjectContext(slug);
  const outcome = await submitSolution({
    user,
    project,
    rawBody: body,
    config,
    repo: prismaSolutionRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }

  if (project?.authorEmail) {
    void dispatchActivityNotification({
      kind: "SOLUTION_SUBMITTED",
      recipientEmail: project.authorEmail,
      appName: config.appName,
      appUrl: config.appUrl,
      projectVisibility: project.visibility,
      projectTitle: project.title,
      projectSlug: project.slug,
      actorLabel: user.username ? `@${user.username}` : user.name ?? "A member",
      solutionSummary: project.visibility === "PUBLIC" ? outcome.solution.summary : undefined,
    }).catch(() => undefined);
  }

  return NextResponse.json({ solution: outcome.solution }, { status: 201 });
}
