import { displayAuthorSelect, publicAuthor } from "@/lib/member-display";
import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import { remapAssessments } from "@/lib/existing-solutions";
import { parseStoredAssessmentsJson } from "@/lib/project-alternatives-service";
import { ConflictError } from "@/lib/errors";
import {
  resolveProjectDetailAccess,
  updateProjectWithRequirements,
  type ProjectUpdateRepository,
} from "@/lib/projects-service";
import { readBoundedJsonBody } from "@/lib/request-body";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const prismaUpdateRepo: ProjectUpdateRepository = {
  async updateProject(projectId, data) {
    return db.$transaction(async (tx) => {
      // Serialize visibility edits with featured placement and status changes.
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR NO KEY UPDATE`;
      const current = await tx.project.findUnique({
        where: { id: projectId },
        select: { status: true, visibility: true, _count: { select: { solutions: true } } },
      });
      if (!current || current.status === "ACCEPTED" || current.status === "CANCELLED") {
        throw new ConflictError("Project can no longer be edited because its status changed.");
      }
      if (data.requirements && current._count.solutions > 0) {
        throw new ConflictError(
          "Cannot replace requirement items after proposed solutions have been submitted.",
        );
      }

      if (data.requirements) {
        const before = await tx.requirementItem.findMany({ where: { projectId }, orderBy: { order: "asc" } });
        const rows = await tx.projectAlternative.findMany({ where: { projectId } });
        for (const row of rows) {
          const cells = remapAssessments(parseStoredAssessmentsJson(row.assessmentsJson),
            before.map(r => ({ ...r, details: r.details ?? undefined })), data.requirements);
          const assessmentsJson = JSON.stringify(cells);
          if (assessmentsJson !== row.assessmentsJson) {
            await tx.projectAlternative.update({ where: { id: row.id }, data: { assessmentsJson } });
          }
        }
        await tx.requirementItem.deleteMany({ where: { projectId } });
      }
      // A timestamp left on a legacy private project must not reactivate on publication.
      const clearFeaturedPlacement = data.featuredUntil === null ||
        (current.visibility === "PRIVATE" && data.visibility === "PUBLIC");
      return tx.project.update({
        where: { id: projectId },
        data: {
          ...(data.title !== undefined ? { title: data.title } : {}),
          ...(data.description !== undefined ? { description: data.description } : {}),
          ...(data.deliverable !== undefined ? { deliverable: data.deliverable } : {}),
          ...(data.acceptanceChecks !== undefined ? { acceptanceChecks: data.acceptanceChecks } : {}),
          ...(data.tags !== undefined ? { tags: data.tags } : {}),
          ...(data.visibility !== undefined ? { visibility: data.visibility } : {}),
          ...(clearFeaturedPlacement ? { featuredUntil: null } : {}),
          ...(data.requirements
            ? {
                requirements: {
                  create: data.requirements.map((req, index) => ({
                    order: index,
                    title: req.title,
                    details: req.details,
                    priority: req.priority,
                  })),
                },
              }
            : {}),
        },
        include: {
          requirements: { orderBy: { order: "asc" } },
        },
      });
    }, { isolationLevel: "ReadCommitted" });
  },
};

export async function GET(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  if (!canBrowsePublic(user, config)) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers });
  }

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      author: {
        select: displayAuthorSelect,
      },
      requirements: {
        orderBy: { order: "asc" },
      },
      bounty: {
        select: { amountCents: true, currency: true, status: true, provider: true },
      },
      invites: {
        select: {
          invitedUserId: true,
          email: true,
          token: true,
          expiresAt: true,
          revokedAt: true,
        },
      },
      acceptedSolution: {
        select: { authorId: true },
      },
      votes: user
        ? {
            where: { userId: user.id },
            select: { userId: true },
          }
        : false,
      _count: {
        select: { solutions: true },
      },
    },
  });

  const outcome = resolveProjectDetailAccess({
    user,
    project: project
      ? {
          ...project,
          acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
        }
      : null,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers });
  }

  const { author, votes, featuredUntil: _placement, ...record } = outcome.project;
  return NextResponse.json({
    project: { ...record, author: publicAuthor(author) },
    permissions: outcome.permissions,
    viewerHasVoted: Boolean(Array.isArray(votes) && votes.length > 0),
  }, { headers });
}

export async function PATCH(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to edit this project." },
      { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "project-edit",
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

  const existing = await db.project.findUnique({
    where: { slug },
    include: {
      requirements: { orderBy: { order: "asc" } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      _count: { select: { solutions: true } },
    },
  });

  const outcome = await updateProjectWithRequirements({
    user,
    existingProject: existing
      ? {
          ...existing,
          hasSolutions: existing._count.solutions > 0,
        }
      : null,
    rawBody: body,
    repo: prismaUpdateRepo,
    config: getConfig(),
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }

  return NextResponse.json({ project: outcome.project });
}
