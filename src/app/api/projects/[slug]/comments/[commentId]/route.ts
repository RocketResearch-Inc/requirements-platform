import { NextResponse } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import {
  deleteProjectComment,
  type ProjectCommentRepository,
} from "@/lib/project-comments-service";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string; commentId: string }>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function DELETE(request: Request, context: RouteContext) {
  const { slug, commentId } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to remove a comment." },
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

  const project = await db.project.findUnique({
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

  const repo: Pick<ProjectCommentRepository, "findById" | "hideComment"> = {
    async findById(id) {
      return db.projectComment.findUnique({ where: { id } });
    },
    async hideComment(id, hiddenAt) {
      const updated = await db.projectComment.updateMany({
        where: { id, hiddenAt: null },
        data: { hiddenAt },
      });
      return updated.count > 0;
    },
  };

  const outcome = await deleteProjectComment({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    commentId,
    config,
    repo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return NextResponse.json({ ok: true }, { status: 200, headers: NO_STORE_HEADERS });
}
