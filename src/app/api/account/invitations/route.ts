import { getConfig } from "@/lib/config";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { readInvitationBody } from "@/lib/invitation-proof";
import { useInvitation } from "@/lib/pending-invitations";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Origin" };

export async function POST(request: Request) {
  const config = getConfig();
  if (!config.selfEnrollBeta) return new Response(null, { status: 404, headers });
  if (new URL(request.url).search || request.headers.get("origin") !== new URL(config.appUrl).origin) {
    return new Response(null, { status: 403, headers });
  }
  try {
    const user = await getCurrentEntitlementUser();
    if (!user) return new Response(null, { status: 401, headers });
    const limited = await enforceWriteRateLimit({ bucket: "invite-claim", request, userId: user.id,
      trustedProxyMode: config.trustedProxyMode });
    if (limited) return limited;
    const body = await readInvitationBody(request);
    const result = body && await useInvitation(user, body.code, body.action, body.id);
    return result ? Response.json(result, { headers }) : Response.json(
      { error: "Invitation unavailable. Check the account and code or ask for a replacement." },
      { status: 400, headers });
  } catch {
    return Response.json({ error: "Please check Account before retrying." }, { status: 503, headers });
  }
}
