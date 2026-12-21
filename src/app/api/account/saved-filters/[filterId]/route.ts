import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { deleteSavedFilter } from "@/lib/pro-membership-service";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

interface RouteContext {
  params: Promise<{ filterId: string }>;
}

export async function DELETE(request: Request, context: RouteContext) {
  const { filterId } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();

  if (user) {
    const limited = await enforceWriteRateLimit({
      bucket: "saved-filter",
      request,
      userId: user.id,
      trustedProxyMode: config.trustedProxyMode,
    });
    if (limited) return limited;
  }

  const outcome = await deleteSavedFilter({
    user,
    filterId,
    repo: {
      async deleteOwnedFilter(id, userId) {
        const res = await db.savedFilter.deleteMany({ where: { id, userId } });
        return res.count > 0;
      },
    },
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }
  return Response.json({ deletedId: outcome.deletedId }, { status: 200, headers: NO_STORE_HEADERS });
}
