import { createPrismaEmailAuthRepo } from "@/lib/email-auth-prisma";
import { completePasswordReset } from "@/lib/email-auth-service";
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
    bucket: "email-reset-password",
    request,
    userId: "anon-reset-confirm",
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

  const outcome = await completePasswordReset({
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

  return Response.json(
    { ok: true, message: outcome.message },
    { status: outcome.statusCode, headers: NO_STORE_HEADERS },
  );
}
