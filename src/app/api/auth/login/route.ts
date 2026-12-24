import { createPrismaEmailAuthRepo } from "@/lib/email-auth-prisma";
import { loginWithEmailPassword } from "@/lib/email-auth-service";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function POST(request: Request) {
  const config = getConfig();
  const limited = await enforceWriteRateLimit({
    bucket: "email-login",
    request,
    userId: "anon-login",
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return Response.json(
      { error: "Invalid JSON payload." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const outcome = await loginWithEmailPassword({
    rawBody,
    config,
    repo: createPrismaEmailAuthRepo(db),
  });

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  const maxAge = Math.max(1, Math.floor((outcome.expires.getTime() - Date.now()) / 1000));
  const cookieParts = [
    `${outcome.cookieName}=${outcome.sessionToken}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
  ];
  if (outcome.secure) {
    cookieParts.push("Secure");
  }

  return Response.json(
    { ok: true },
    {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "Set-Cookie": cookieParts.join("; "),
      },
    },
  );
}
