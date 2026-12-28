import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { newBetaSessionToken } from "./auth-policy.ts";
import { betaEnrollmentVersion } from "./beta-access.ts";
import type { PlatformConfig } from "./config.ts";
import { SESSION_TTL_MS } from "./email-auth-service.ts";
import { escapeEmailHtml } from "./email-template.ts";
import { isEmailAllowedForInstance } from "./entitlements.ts";
import type { TransactionalMailer } from "./mailer.ts";

export const DEVICE_COOKIE = "__Host-email-device";
export const DEVICE_SECONDS = 600;
const prefix = "device-v1:";
const fields = {
  id: true, email: true, emailVerified: true, passwordHash: true, role: true,
  betaRemoval: { select: { userId: true } }, accounts: { select: { id: true }, take: 1 },
} as const;

export function deviceEnabled(config: PlatformConfig, env = process.env) {
  return env.PASSWORDLESS_EMAIL_ENABLED === "true" && config.emailAuthEnabled &&
    !config.authDevLogin && !config.allowReadOnlyPreview && config.appUrl.startsWith("https://") &&
    (env.AUTH_SECRET?.trim().length ?? 0) >= 32 &&
    (!config.restrictedBeta || !!betaEnrollmentVersion(config, env));
}

export function deviceFlow(config: PlatformConfig, secret: string) {
  if (secret.trim().length < 32) throw new Error("Sign-in unavailable");
  const mac = (...parts: unknown[]) => createHmac("sha256", secret)
    .update(JSON.stringify([prefix, config.appUrl, config.restrictedBeta, config.selfEnrollBeta, ...parts]))
    .digest("hex");
  // The label is a public visual comparison, never a credential.
  const label = (token: string) => mac("label", token).slice(0, 8).toUpperCase();
  const record = (cookie: string, tab: string) => mac("record", cookie, tab);
  function begin(tab: string) {
    const cookie = randomBytes(32).toString("hex");
    const token = record(cookie, tab);
    return { cookie, token, label: label(token) };
  }
  function eligible(u: {
    id: string; email: string; emailVerified: Date | null; passwordHash: string | null;
    role: string; betaRemoval: unknown; accounts: unknown[];
  } | null) {
    if (!u || u.role !== "USER" || !u.emailVerified || !u.passwordHash || u.betaRemoval ||
        u.accounts.length || !isEmailAllowedForInstance(u.email, config)) return null;
    return { id: u.id, email: u.email, stamp: mac("identity", u.id, u.email, u.emailVerified, u.passwordHash) };
  }

  async function issue(db: PrismaClient, mailer: TransactionalMailer, email: string, token: string, expires: Date) {
    await db.verificationToken.deleteMany({ where: { identifier: { startsWith: prefix }, expires: { lte: new Date() } } });
    const user = eligible(await db.user.findUnique({ where: { email }, select: fields }));
    if (!user || expires.getTime() <= Date.now()) return;
    const identifier = prefix + "waiting:" + user.id + ":" + user.stamp;
    await db.verificationToken.create({ data: { token, identifier, expires } });
    const code = label(token);
    const host = new URL(config.appUrl).host;
    // The fragment never goes through a GET, referrer or redirect. No GET approves a device.
    const link = config.appUrl + "/signin/approve#" + code + "." + token + "." + mac("mail", token);
    // Keep the visible instructions identical in both alternatives. The label
    // belongs in the message body, never a hidden notification preview.
    const heading = "Review a browser sign-in request";
    const intro = "A browser requested sign-in at " + host + ".";
    const check = "Only approve if you started this request and the browser shows this label:";
    const warning = "Approval signs in the requesting browser. If you did not request this, ignore this email. Never forward this link.";
    const next = "The link expires in 10 minutes. After approval, select Finish sign-in in the original tab.";
    const html = escapeEmailHtml;
    try {
      await mailer.send({
        to: user.email,
        subject: heading,
        text: [config.appName, heading, intro, check, code, warning, next, link].join("\n\n"),
        html: [
          '<div style="max-width:520px;margin:16px auto;padding:22px;border:1px solid #cbd5e1;border-top:4px solid #2563eb;border-radius:10px;background:#fff;color:#0f172a;font:16px/1.5 Arial,sans-serif">',
          `<strong style="color:#1d4ed8">${html(config.appName)}</strong>`,
          `<h1 style="font-size:21px">${heading}</h1>`,
          `<p>${html(intro)}</p>`,
          `<p>${check}</p>`,
          `<strong style="font: bold 22px monospace;letter-spacing:2px">${code}</strong>`,
          `<p>${warning}</p>`,
          `<a href="${html(link)}" style="display:inline-block;background:#0f172a;color:#fff;padding:12px 18px;border-radius:7px;font-weight:bold">Review Sign-In Request</a>`,
          `<p>${next}</p>`,
          '</div>',
        ].join("\n"),
      });
    } catch {
      await db.verificationToken.deleteMany({ where: { token, identifier } });
      throw new Error("Email delivery failed");
    }
  }

  async function decide(db: PrismaClient, proof: string, approve: boolean) {
    const match = /^([0-9A-F]{8})\.([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(proof);
    if (!match || match[1] !== label(match[2]) || !timingSafeEqual(Buffer.from(match[3]), Buffer.from(mac("mail", match[2])))) return false;
    const token = match[2];
    const row = await db.verificationToken.findUnique({ where: { token } });
    if (!row || !row.identifier.startsWith(prefix + "waiting:")) return false;
    const where = { token, identifier: row.identifier, expires: { gt: new Date() } };
    const result = approve
      ? await db.verificationToken.updateMany({ where, data: { identifier: row.identifier.replace("waiting:", "approved:") } })
      : await db.verificationToken.deleteMany({ where });
    return result.count === 1;
  }

  async function finish(db: PrismaClient, cookie: string, tab: string, cancel = false) {
    const token = record(cookie, tab);
    if (cancel) {
      await db.verificationToken.deleteMany({ where: { token, identifier: { startsWith: prefix } } });
      return null;
    }
    return db.$transaction(async tx => {
      const row = await tx.verificationToken.findUnique({ where: { token } });
      if (!row || !row.identifier.startsWith(prefix + "approved:") || row.expires.getTime() <= Date.now()) return null;
      const [, , id, stamp] = row.identifier.split(":");
      if (!id || !stamp) return null;
      // Serialize with password resets. A reset either invalidates this proof or revokes the new session.
      await tx.$queryRaw`SELECT id FROM "User" WHERE id = ${id} FOR UPDATE`;
      const user = eligible(await tx.user.findUnique({ where: { id }, select: fields }));
      const taken = await tx.verificationToken.deleteMany({
        where: { token, identifier: row.identifier, expires: { gt: new Date() } },
      });
      if (taken.count !== 1 || !user || user.stamp !== stamp) return null;
      const sessionToken = config.restrictedBeta ? newBetaSessionToken() : randomUUID();
      const expires = new Date(Date.now() + SESSION_TTL_MS);
      await tx.session.create({ data: { userId: id, sessionToken, expires } });
      return sessionToken;
    });
  }
  return { begin, issue, decide, finish, recipientKey: (email: string) => mac("quota", email) };
}
