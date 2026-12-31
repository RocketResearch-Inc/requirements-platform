import { NextResponse, type NextRequest } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { db } from "@/lib/db";
import {
  createProjectAlternative,
  listProjectAlternatives,
  type ProjectAlternativeRepo,
} from "@/lib/project-alternatives-service";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  Vary: "Cookie",
};

function createPrismaAlternativeRepo(): ProjectAlternativeRepo {
  return {
    listByProjectId: (projectId) =>
      db.projectAlternative.findMany({
        where: { projectId },
        orderBy: { updatedAt: "desc" },
        include: { author: { select: { username: true, name: true } } },
      }),
    findById: (id) =>
      db.projectAlternative.findUnique({
        where: { id },
        include: { author: { select: { username: true, name: true } } },
      }),
    countByProjectId: (projectId) =>
      db.projectAlternative.count({ where: { projectId } }),
    findByProjectAndName: (projectId, nameNormalized) =>
      db.projectAlternative.findUnique({
        where: { projectId_nameNormalized: { projectId, nameNormalized } },
        select: { id: true },
      }),
    create: (data) =>
      db.projectAlternative.create({
        data,
        include: { author: { select: { username: true, name: true } } },
      }),
    update: (id, data) =>
      db.projectAlternative.update({
        where: { id },
        data,
        include: { author: { select: { username: true, name: true } } },
      }),
    delete: async (id) => {
      await db.projectAlternative.delete({ where: { id } });
    },
  };
}

async function loadProjectForAlternatives(slug: string) {
  return db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      authorId: true,
      title: true,
      description: true,
      deliverable: true,
      tags: true,
      visibility: true,
      status: true,
      voteCount: true,
      requirements: {
        orderBy: { order: "asc" },
        select: { order: true, title: true, details: true, priority: true },
      },
      acceptedSolution: { select: { authorId: true } },
      invites: {
        select: {
          invitedUserId: true,
          email: true,
          token: true,
          expiresAt: true,
          revokedAt: true,
        },
      },
    },
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const inviteToken = request.nextUrl.searchParams.get("invite") ?? undefined;
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const project = await loadProjectForAlternatives(slug).catch(() => null);

  const outcome = await listProjectAlternatives({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    config,
    inviteToken,
    repo: createPrismaAlternativeRepo(),
  });

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json(
    { alternatives: outcome.alternatives },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const originCheck = validateSameOriginMutation(request);
  if (!originCheck.allowed) {
    return NextResponse.json(
      { error: originCheck.reason },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const config = getConfig();
  if (config.allowReadOnlyPreview) {
    return NextResponse.json(
      { error: "Adding alternatives is disabled in read-only preview mode." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to add an existing solution candidate." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const limited = await enforceWriteRateLimit({
    bucket: "project-alternative",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 32 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: parsed.status, headers: NO_STORE_HEADERS },
    );
  }

  const { slug } = await context.params;
  const inviteToken = request.nextUrl.searchParams.get("invite") ?? undefined;
  const project = await loadProjectForAlternatives(slug).catch(() => null);

  const outcome = await createProjectAlternative({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    requirementCount: project?.requirements.length ?? 0,
    config,
    inviteToken,
    rawBody: parsed.value,
    repo: createPrismaAlternativeRepo(),
  });

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { alternative: outcome.alternative },
    { status: 201, headers: NO_STORE_HEADERS },
  );
}
