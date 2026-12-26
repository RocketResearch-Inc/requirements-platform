import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { updateUserPreferences } from "@/lib/pro-membership-service";
import { readBoundedJsonBody } from "@/lib/request-body";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function PATCH(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const limited = await enforceWriteRateLimit({
    bucket: "account-preferences",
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
