import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { updateUserPreferences } from "@/lib/pro-membership-service";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function PATCH(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();

  if (user) {
    const limited = await enforceWriteRateLimit({
      bucket: "account-preferences",
      request,
      userId: user.id,
      trustedProxyMode: config.trustedProxyMode,
    });
    if (limited) return limited;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json({ error: "Invalid JSON payload." }, { status: 400, headers: NO_STORE_HEADERS });
  }

  const outcome = await updateUserPreferences({
    user,
    rawBody,
    repo: {
      async updatePreferences(userId, data) {
        return db.user.update({
          where: { id: userId },
          data,
          select: {
            feedInstructionsDismissedAt: true,
            showProBadge: true,
          },
        });
      },
    },
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }
  return Response.json(
    {
      feedInstructionsDismissed: Boolean(outcome.preferences.feedInstructionsDismissedAt),
      feedInstructionsDismissedAt: outcome.preferences.feedInstructionsDismissedAt?.toISOString() ?? null,
      showProBadge: outcome.preferences.showProBadge,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
