import { after, NextResponse, type NextRequest } from "next/server";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { deviceEnabled, deviceFlow, DEVICE_COOKIE, DEVICE_SECONDS } from "@/lib/email-device";
import { normalizeEmailAddress, resolveSessionCookieSpec, SESSION_TTL_MS } from "@/lib/email-auth-service";
import { createConfiguredMailer } from "@/lib/mailer";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";
const cookieFlags = { path: "/", secure: true, httpOnly: true } as const;
function reply(status: number, data: object = { ok: false }) {
  return NextResponse.json(data, {
    status, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie", "Referrer-Policy": "no-referrer" },
  });
}

export async function POST(request: NextRequest) {
  try {
    const config = getConfig();
    if (!deviceEnabled(config)) return reply(404);
    if (request.headers.get("origin") !== new URL(config.appUrl).origin ||
        !/^application\/json(?:;|$)/i.test(request.headers.get("content-type") ?? "") ||
        request.nextUrl.search) return reply(403);
    const parsed = await readBoundedJsonBody(request, { maxBytes: 1024 });
    if (!parsed.ok) return reply(parsed.status);
    if (!parsed.value || typeof parsed.value !== "object") return reply(400);
    const { action, email: raw, tab, proof } = parsed.value as Record<string, unknown>;
    const flow = deviceFlow(config, process.env.AUTH_SECRET!);
    const common = { request, trustedProxyMode: config.trustedProxyMode };
    if (action === "approve" || action === "deny") {
      if (typeof proof !== "string") return reply(400);
      const limited = await enforceWriteRateLimit({ ...common, bucket: "device-confirm", userId: "anonymous" });
      if (limited) return limited;
      return await flow.decide(db, proof, action === "approve") ? reply(200, { ok: true }) : reply(400);
    }
    if (typeof tab !== "string" || !/^[a-f0-9]{64}$/.test(tab)) return reply(400);
    const { cookieName } = resolveSessionCookieSpec(config.appUrl);
    if (request.cookies.getAll().some(c => c.name === cookieName || c.name.startsWith(cookieName + "."))) {
      return reply(409); // Never replace a session established in another tab.
    }
    if (action === "start") {
      const email = normalizeEmailAddress(raw);
      if (!email || /[<>,;\x00-\x1f\x7f]/.test(email)) return reply(400);
      const limited = await enforceWriteRateLimit({ ...common, bucket: "device-start", userId: "anonymous" })
        ?? await enforceWriteRateLimit({ ...common, bucket: "device-address", userId: flow.recipientKey(email) });
      if (limited) return limited;
      const mailer = createConfiguredMailer();
      if (!mailer) return reply(503);
      const { cookie, token, label } = flow.begin(tab);
      const expires = new Date(Date.now() + DEVICE_SECONDS * 1000);
      // Same public response and scheduling for unknown, ineligible and registered addresses.
      after(async () => {
        try { await flow.issue(db, mailer, email, token, expires); }
        catch { console.error("Sign-in email unavailable"); }
      });
      const response = reply(202, { ok: true, label });
      response.cookies.set(DEVICE_COOKIE, cookie, { ...cookieFlags, sameSite: "strict", maxAge: DEVICE_SECONDS });
      return response;
    }
    if (action !== "finish" && action !== "cancel") return reply(400);
    const cookie = request.cookies.get(DEVICE_COOKIE)?.value;
    if (!cookie || !/^[a-f0-9]{64}$/.test(cookie)) return reply(400);
    const limited = await enforceWriteRateLimit({ ...common, bucket: "device-check", userId: "anonymous" });
    if (limited) return limited;
    const session = await flow.finish(db, cookie, tab, action === "cancel");
    if (!session && action === "finish") return reply(202, { pending: true });
    const response = reply(200, { ok: true });
    response.cookies.set(DEVICE_COOKIE, "", { ...cookieFlags, sameSite: "strict", maxAge: 0 });
    if (session) response.cookies.set(cookieName, session, { ...cookieFlags, sameSite: "lax", maxAge: SESSION_TTL_MS / 1000 });
    return response;
  } catch {
    return reply(503);
  }
}
