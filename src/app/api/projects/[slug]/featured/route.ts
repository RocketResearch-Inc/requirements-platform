import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canUseProFeatures } from "@/lib/entitlements";
import { toggleProjectFeaturedPlacement } from "@/lib/pro-membership-service";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function PATCH(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const limited = await enforceWriteRateLimit({
    bucket: "project-featured",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const outcome = await db.$transaction(async (tx) => {
    if (canUseProFeatures(user)) {
      // Serialize the count and update across this member's projects.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${user.id} FOR NO KEY UPDATE`;
    }

    const project = await tx.project.findUnique({
      where: { slug },
      select: {
        id: true,
        authorId: true,
        slug: true,
        visibility: true,
        status: true,
        featuredUntil: true,
        invites: {
          select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
        },
        acceptedSolution: { select: { authorId: true } },
      },
    });

    return toggleProjectFeaturedPlacement({
      user,
      project: project
        ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
        : null,
      rawBody,
      config,
      repo: {
        async countActiveFeaturedByUser(userId, excludeProjectId, now) {
          return tx.project.count({
            where: {
              authorId: userId,
              id: { not: excludeProjectId },
              visibility: "PUBLIC",
              status: { in: ["OPEN", "EVALUATING"] },
              featuredUntil: { gt: now },
            },
          });
        },
        async setFeaturedUntil(projectId, featuredUntil) {
          // Recheck eligibility at the write in case a project edit raced this request.
          const updated = await tx.project.updateMany({
            where: {
              id: projectId,
              authorId: user.id,
              visibility: featuredUntil ? "PUBLIC" : undefined,
              status: featuredUntil ? { in: ["OPEN", "EVALUATING"] } : undefined,
            },
            data: { featuredUntil },
          });
          return updated.count > 0 ? { id: projectId, featuredUntil } : null;
        },
      },
    });
  }, { isolationLevel: "ReadCommitted" });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return Response.json(
    { featuredUntil: outcome.featuredUntil?.toISOString() ?? null },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
