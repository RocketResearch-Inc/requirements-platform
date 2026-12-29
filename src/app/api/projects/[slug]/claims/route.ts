import { NextResponse } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import {
  clearBuilderClaim,
  listBuilderClaims,
  setBuilderClaim,
  type BuilderClaimRepository,
} from "@/lib/builder-claims-service";
import { canAccessProject } from "@/lib/entitlements";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { displayAuthorSelect, publicAuthor } from "@/lib/member-display";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

async function loadProjectPolicy(slug: string) {
  return db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      authorId: true,
      visibility: true,
      status: true,
      acceptedSolution: { select: { authorId: true } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
    },
  });
}

export async function GET(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const project = await loadProjectPolicy(slug);

  const authorMap = new Map<
    string,
    { label: string; username: string | null; image: string | null }
  >();
  const now = new Date();

  const repo: Pick<BuilderClaimRepository, "listByProject"> = {
    async listByProject(projectId) {
      const rows = await db.projectBuilderClaim.findMany({
        where: { projectId },
        orderBy: { updatedAt: "desc" },
        take: 25,
        include: { user: { select: displayAuthorSelect } },
      });
      for (const row of rows) {
        const display = publicAuthor(row.user, now);
        authorMap.set(row.userId, {
          label: row.user.username ?? row.user.name ?? "member",
          username: row.user.username ?? null,
          image: display.image,
        });
      }
      return rows;
    },
  };

  const outcome = await listBuilderClaims({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    config,
    repo,
    inviteToken,
    now,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return NextResponse.json(
    {
      claims: outcome.claims.map((c) => {
        const author = authorMap.get(c.userId);
        return {
          userId: c.userId,
          authorLabel: author?.label ?? "member",
          authorUsername: author?.username ?? null,
          authorImage: author?.image ?? null,
          note: c.note,
          updatedAt: c.updatedAt.toISOString(),
        };
      }),
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

async function anonymousWrite(slug: string, config: ReturnType<typeof getConfig>) {
  const visible = await db.project.findUnique({
    where: { slug },
    select: { id: true, authorId: true, visibility: true, status: true },
  });
  if (!visible || !canAccessProject(null, visible, config)) {
    return NextResponse.json({ error: "Project not found." }, { status: 404, headers: NO_STORE_HEADERS });
  }
  return NextResponse.json({ error: "Sign in to update your building status." }, { status: 401, headers: NO_STORE_HEADERS });
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) return anonymousWrite(slug, config);
  const limited = await enforceWriteRateLimit({
    bucket: "project-claim",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 8 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status, headers: NO_STORE_HEADERS });
  }

  const project = await loadProjectPolicy(slug);
  const repo: Pick<BuilderClaimRepository, "upsertClaim"> = {
    async upsertClaim(data) {
      return db.projectBuilderClaim.upsert({
        where: { userId_projectId: { userId: data.userId, projectId: data.projectId } },
        create: { userId: data.userId, projectId: data.projectId, note: data.note },
        update: { note: data.note },
      });
    },
  };

  const outcome = await setBuilderClaim({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    rawBody: parsed.value,
    config,
    repo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return NextResponse.json(
    {
      claim: {
        userId: outcome.claim.userId,
        note: outcome.claim.note,
        updatedAt: outcome.claim.updatedAt.toISOString(),
      },
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function DELETE(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) return anonymousWrite(slug, config);
  const limited = await enforceWriteRateLimit({
    bucket: "project-claim",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const project = await loadProjectPolicy(slug);
  const repo: Pick<BuilderClaimRepository, "deleteClaim"> = {
    async deleteClaim(projectId, userId) {
      const deleted = await db.projectBuilderClaim.deleteMany({
        where: { projectId, userId },
      });
      return deleted.count > 0;
    },
  };

  const outcome = await clearBuilderClaim({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    config,
    repo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
}
