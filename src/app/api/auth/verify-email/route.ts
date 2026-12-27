import { createPrismaEmailAuthRepo } from "@/lib/email-auth-prisma";
import { verifyEmailToken } from "@/lib/email-auth-service";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

// Old emailed URLs and link scanners cannot activate an account with GET.
export async function GET() {
  return Response.redirect(new URL("/signin?verified=invalid", getConfig().appUrl), 303);
}

export async function POST(request: Request) {
  const config = getConfig();
  if (!config.emailAuthEnabled) return Response.json({ ok: false }, { status: 503, headers });
  const limited = await enforceWriteRateLimit({
    bucket: "email-reset-password",
    userId: "anon-registration-confirm",
    trustedProxyMode: config.trustedProxyMode,
    request,
  });
  if (limited) return limited;
  const body: unknown = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || !("token" in body) || typeof body.token !== "string" ||
      !("password" in body) || typeof body.password !== "string") {
    return Response.json({ ok: false }, { status: 400, headers });
  }
  const result = await verifyEmailToken({
    rawToken: body.token, password: body.password, repo: createPrismaEmailAuthRepo(db),
  });
  return Response.json({ ok: result.ok }, { status: result.ok ? 200 : 400, headers });
}
