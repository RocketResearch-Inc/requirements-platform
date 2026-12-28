import { NextResponse } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { canAccessProject } from "@/lib/entitlements";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { displayAuthorSelect, publicAuthor } from "@/lib/member-display";
import {
  addProjectComment,
  listProjectComments,
  type ProjectCommentRepository,
} from "@/lib/project-comments-service";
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
    { label: string; username: string | null; image: string | null; accountTier: "FREE" | "PRO" | "OFFICIAL"; proBadge: boolean }
  >();
  const now = new Date();

  const repo: Pick<ProjectCommentRepository, "listByProject"> = {
    async listByProject(projectId) {
      const rows = await db.projectComment.findMany({
        where: { projectId, hiddenAt: null },
        orderBy: { createdAt: "asc" },
        take: 100,
        include: { author: { select: displayAuthorSelect } },
      });
      for (const row of rows) {
        const display = publicAuthor(row.author, now);
        authorMap.set(row.id, {
          label: row.author.username ?? row.author.name ?? "member",
          username: row.author.username ?? null,
          image: display.image,
          accountTier: display.accountTier,
          proBadge: display.proBadge,
        });
      }
      return rows;
    },
  };

  const outcome = await listProjectComments({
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
      comments: outcome.comments.map((c) => {
        const author = authorMap.get(c.id);
        return {
          id: c.id,
          authorId: c.authorId,
          authorLabel: author?.label ?? "member",
          authorUsername: author?.username ?? null,
          authorImage: author?.image ?? null,
          authorAccountTier: author?.accountTier ?? "FREE",
          proBadge: author?.proBadge ?? false,
          isRequester: project ? c.authorId === project.authorId : false,
          body: c.body,
          createdAt: c.createdAt.toISOString(),
        };
      }),
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    // Only disclose sign-in requirements for an anonymously visible project.
    const visible = await db.project.findUnique({
      where: { slug },
      select: { id: true, authorId: true, visibility: true, status: true },
    });
    if (!visible || !canAccessProject(null, visible, config)) {
      return NextResponse.json({ error: "Project not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(
      { error: "Sign in to post a clarifying question or comment." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "project-comment",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 32 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status, headers: NO_STORE_HEADERS });
  }

  const project = await loadProjectPolicy(slug);
  const repo: Pick<ProjectCommentRepository, "createComment"> = {
    async createComment(data) {
      return db.projectComment.create({ data });
    },
  };

  const outcome = await addProjectComment({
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
      comment: {
        id: outcome.comment.id,
        authorId: outcome.comment.authorId,
        body: outcome.comment.body,
        createdAt: outcome.comment.createdAt.toISOString(),
      },
    },
    { status: 201, headers: NO_STORE_HEADERS },
  );
}
