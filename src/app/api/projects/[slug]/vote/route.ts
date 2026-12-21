import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { ConflictError, ForbiddenStateError } from "@/lib/errors";
import { toggleProjectVote, type ProjectVoteRepository } from "@/lib/votes-service";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002");
}

const prismaVoteRepo: ProjectVoteRepository = {
  async toggleVote(userId, projectId) {
    return db.$transaction(async (tx) => {
      const current = await tx.project.findUnique({
        where: { id: projectId },
        select: { visibility: true, status: true },
      });

      if (!current || current.visibility !== "PUBLIC") {
        throw new ForbiddenStateError("Private projects are excluded from community voting.");
      }
      if (current.status !== "OPEN" && current.status !== "EVALUATING") {
        throw new ConflictError(`Voting is closed for projects in ${current.status} status.`);
      }

      // Atomic deleteMany avoids P2025 races on concurrent double-taps.
      const deleted = await tx.projectVote.deleteMany({
        where: { userId, projectId },
      });

      let voted = false;
      if (deleted.count === 0) {
        try {
          await tx.projectVote.create({ data: { userId, projectId } });
          voted = true;
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            voted = true;
          } else {
            throw err;
          }
        }
      }

      const voteCount = await tx.projectVote.count({ where: { projectId } });
      await tx.project.update({ where: { id: projectId }, data: { voteCount } });
      return { voted, voteCount };
    });
  },
};

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite");

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (user) {
    const limited = await enforceWriteRateLimit({
      bucket: "project-vote",
      request,
      userId: user.id,
      trustedProxyMode: config.trustedProxyMode,
    });
    if (limited) return limited;
  }

  const project = await db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      authorId: true,
      visibility: true,
      status: true,
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
    },
  });

  const outcome = await toggleProjectVote({
    user,
    project,
    repo: prismaVoteRepo,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode });
  }

  return NextResponse.json({
    voted: outcome.voted,
    voteCount: outcome.voteCount,
  });
}
