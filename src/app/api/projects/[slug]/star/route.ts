import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { toggleProjectStar, type ProjectStarRepository } from "@/lib/stars-service";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

function isUniqueConstraintError(err: unknown): boolean {
  return Boolean(err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002");
}

const prismaStarRepo: ProjectStarRepository = {
  async toggleStar(projectId, userId) {
    return db.$transaction(async (tx) => {
      const deleted = await tx.projectStar.deleteMany({
        where: { userId, projectId },
      });
      let starred = false;
      if (deleted.count === 0) {
        try {
          await tx.projectStar.create({
            data: { userId, projectId },
          });
          starred = true;
        } catch (err) {
          if (isUniqueConstraintError(err)) {
            starred = true;
          } else {
            throw err;
          }
        }
      }
      const starCount = await tx.projectStar.count({ where: { projectId } });
      return { starred, starCount };
    });
  },
};

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const inviteToken = new URL(request.url).searchParams.get("invite");
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to star this project." },
      { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "project-star",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
    },
  });

  const outcome = await toggleProjectStar({
    user,
    project: project
      ? {
          id: project.id,
          authorId: project.authorId,
          visibility: project.visibility,
          status: project.status,
          acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
          invites: project.invites,
        }
      : null,
    config,
    repo: prismaStarRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode });
  }
  return NextResponse.json({ starred: outcome.starred, starCount: outcome.starCount });
}
