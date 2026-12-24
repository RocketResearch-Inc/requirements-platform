import { createPrismaEmailAuthRepo } from "@/lib/email-auth-prisma";
import { verifyEmailToken } from "@/lib/email-auth-service";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const config = getConfig();
  const url = new URL(request.url);
  const rawToken = url.searchParams.get("token");

  if (!config.emailAuthEnabled) {
    return Response.redirect(new URL("/signin?verified=disabled", config.appUrl), 303);
  }

  const verified = await verifyEmailToken({
    rawToken,
    repo: createPrismaEmailAuthRepo(db),
  });

  const target = verified.ok ? "/signin?verified=1" : "/signin?verified=invalid";
  return Response.redirect(new URL(target, config.appUrl), 303);
}
