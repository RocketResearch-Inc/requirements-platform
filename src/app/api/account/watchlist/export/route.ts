import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canUseProFeatures } from "@/lib/entitlements";
import { buildAuthorizedWatchlistExport, PRO_UPGRADE_UNAVAILABLE_MESSAGE } from "@/lib/pro-membership-service";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function GET() {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();

  if (!user) {
    return Response.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (!canUseProFeatures(user)) {
    return Response.json({ error: PRO_UPGRADE_UNAVAILABLE_MESSAGE }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const stars = await db.projectStar.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    include: {
      project: {
        select: {
          id: true,
          authorId: true,
          slug: true,
          title: true,
          visibility: true,
          status: true,
          voteCount: true,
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
      },
    },
  });

  const outcome = buildAuthorizedWatchlistExport({
    user,
    config,
    stars: stars.map((st) => ({
      projectId: st.projectId,
      project: {
        ...st.project,
        acceptedSolutionAuthorId: st.project.acceptedSolution?.authorId ?? null,
      },
    })),
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return new Response(JSON.stringify(outcome.payload, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": 'attachment; filename="reqcore-watchlist.json"',
      ...NO_STORE_HEADERS,
    },
  });
}
