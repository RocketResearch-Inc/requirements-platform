import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canUseProFeatures } from "@/lib/entitlements";
import { createSavedFilter, listSavedFilters, PRO_UPGRADE_UNAVAILABLE_MESSAGE } from "@/lib/pro-membership-service";
import { readBoundedJsonBody } from "@/lib/request-body";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function GET() {
  const user = await getCurrentEntitlementUser();
  const outcome = await listSavedFilters({
    user,
    repo: {
      async listByUser(userId) {
        return db.savedFilter.findMany({
          where: { userId },
          orderBy: { createdAt: "desc" },
        });
      },
    },
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }
  return Response.json({ filters: outcome.filters }, { status: 200, headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }
  if (!canUseProFeatures(user)) {
    return Response.json({ error: PRO_UPGRADE_UNAVAILABLE_MESSAGE }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const limited = await enforceWriteRateLimit({
    bucket: "saved-filter",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 16 * 1024 });
  if (!parsed.ok) {
    return Response.json({ error: parsed.error }, { status: parsed.status, headers: NO_STORE_HEADERS });
  }
  const rawBody = parsed.value;

  const outcome = await db.$transaction(
    (tx) => createSavedFilter({
      user,
      rawBody,
      repo: {
        async countByUser(userId) {
          // Hold the member lock across the count and create so concurrent saves share the cap.
          await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR NO KEY UPDATE`;
          return tx.savedFilter.count({ where: { userId } });
        },
        async createFilter(data) {
          return tx.savedFilter.create({ data });
        },
      },
    }),
    { isolationLevel: "ReadCommitted" },
  );

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }
  return Response.json({ filter: outcome.filter }, { status: 201, headers: NO_STORE_HEADERS });
}
