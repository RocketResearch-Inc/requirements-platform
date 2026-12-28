import { normalizeAvatarPng } from "@/lib/avatar-png";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { updateMemberProfile } from "@/lib/profile-service";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function PATCH(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json({ error: "Sign in to update your profile." }, { status: 401, headers: NO_STORE_HEADERS });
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

  const input = parsed.value;
  if (input && typeof input === "object" && "image" in input &&
      typeof input.image === "string" && input.image.trim().startsWith("data:")) {
    const canonical = normalizeAvatarPng(input.image.trim());
    if (!canonical) {
      return Response.json({ error: "Invalid or oversized PNG avatar." }, { status: 400, headers: NO_STORE_HEADERS });
    }
    input.image = canonical;
  }

  const outcome = await updateMemberProfile({
    user,
    rawBody: parsed.value,
    repo: {
      async updateProfile(userId, data) {
        return db.user.update({
          where: { id: userId },
          data,
          select: { username: true, name: true, bio: true, image: true },
        });
      },
    },
  });

  if (!outcome.ok) {
    return Response.json({ error: outcome.error }, { status: outcome.statusCode, headers: NO_STORE_HEADERS });
  }

  return Response.json({ profile: outcome.profile }, { status: 200, headers: NO_STORE_HEADERS });
}
