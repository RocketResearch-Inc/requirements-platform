/**
 * Pure, repository-injected Email + Password registration, verification,
 * revocable PostgreSQL database-session login, and password reset service.
 *
 * Security invariants:
 * - Passwords must be 12-128 characters and are hashed with bcrypt (cost 12).
 * - Verification and password-reset tokens are 32 random bytes stored strictly
 *   as SHA-256 hex digests in `VerificationToken` (never plaintext at rest).
 * - Registration and forgot-password responses are constant-shape to prevent
 *   email enumeration.
 * - Never auto-merges or overwrites an existing OAuth-only account.
 * - Login uses constant-time bcrypt compare (with a dummy hash on missing/OAuth
 *   users), enforces `emailVerified != null`, blocks removed beta accounts, and
 *   issues a revocable DB session compatible with Auth.js v5 (`auth()`/`signOut()`).
 * - Password reset atomically revokes ALL existing sessions for the account.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { newBetaSessionToken } from "./auth-policy.ts";
import type { PlatformConfig } from "./config.ts";
import { isEmailAllowedForInstance } from "./entitlements.ts";
import { generateDefaultUsernameBase, validateProfileInput } from "./profile-service.ts";
import type { TransactionalMailer } from "./mailer.ts";

export const MIN_PASSWORD_LENGTH = 12;
export const MAX_PASSWORD_LENGTH = 128;
export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Valid bcrypt hash of a random string used so unknown-user logins run full bcrypt work.
const DUMMY_BCRYPT_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKxGhu6S9Y8A4wB1m3B0t1Q2c5S7k9x2Z4y6K";
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmailAddress(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  if (email.length < 5 || email.length > 254 || !EMAIL_RE.test(email)) return null;
  return email;
}

export function validatePasswordStrength(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Password is required." };
  }
  if (raw.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`,
    };
  }
  if (raw.length > MAX_PASSWORD_LENGTH) {
    return {
      ok: false,
      error: `Password must be ${MAX_PASSWORD_LENGTH} characters or fewer.`,
    };
  }
  if (raw.includes("\0")) {
    return { ok: false, error: "Password contains an unsupported character." };
  }
  return { ok: true, value: raw };
}

export function validateDisplayName(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== "string") {
    return { ok: false, error: "Display name is required." };
  }
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned.length < 2 || cleaned.length > 60) {
    return { ok: false, error: "Display name must be between 2 and 60 characters." };
  }
  return { ok: true, value: cleaned };
}

export function hashOpaqueToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function resolveSessionCookieSpec(appUrl: string): {
  cookieName: "__Secure-authjs.session-token" | "authjs.session-token";
  secure: boolean;
} {
  const secure = appUrl.startsWith("https://");
  return {
    cookieName: secure ? "__Secure-authjs.session-token" : "authjs.session-token",
    secure,
  };
}

export interface EmailAuthUserRecord {
  id: string;
  email: string;
  name: string | null;
  passwordHash: string | null;
  emailVerified: Date | null;
  isBetaRemoved?: boolean;
}

export interface EmailAuthRepository {
  findUserByEmail(email: string): Promise<EmailAuthUserRecord | null>;
  createUnverifiedEmailUser(data: {
    email: string;
    name: string;
    username?: string | null;
    passwordHash: string;
    selfEnrollBeta: boolean;
  }): Promise<{ id: string; email: string }>;
  replaceVerificationToken(data: {
    identifier: string;
    tokenHash: string;
    expires: Date;
  }): Promise<void>;
  consumeVerificationTokenAndVerifyUser(data: {
    tokenHash: string;
    now: Date;
  }): Promise<{ ok: true; userId: string; email: string } | { ok: false }>;
  createDatabaseSession(data: {
    userId: string;
    sessionToken: string;
    expires: Date;
  }): Promise<void>;
  consumeResetTokenAndUpdatePassword(data: {
    tokenHash: string;
    passwordHash: string;
    now: Date;
  }): Promise<{ ok: true; userId: string } | { ok: false }>;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export async function registerWithEmail(params: {
  rawBody: unknown;
  config: Pick<
    PlatformConfig,
    "emailAuthEnabled" | "appUrl" | "appName" | "selfEnrollBeta" | "restrictedBeta" | "allowedEmailDomains" | "betaAllowedEmails"
  >;
  repo: Pick<EmailAuthRepository, "findUserByEmail" | "createUnverifiedEmailUser" | "replaceVerificationToken">;
  mailer: TransactionalMailer | null;
  bcryptCost?: number;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; message: string; sent: boolean }
  | { ok: false; statusCode: 400 | 503; error: string }
> {
  if (!params.config.emailAuthEnabled || !params.mailer) {
    return {
      ok: false,
      statusCode: 503,
      error: "Email registration is not enabled on this deployment.",
    };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { ok: false, statusCode: 400, error: "Registration payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  const email = normalizeEmailAddress(input.email);
  if (!email) {
    return { ok: false, statusCode: 400, error: "Please enter a valid email address." };
  }
  const nameCheck = validateDisplayName(input.name);
  if (!nameCheck.ok) {
    return { ok: false, statusCode: 400, error: nameCheck.error };
  }
  const passwordCheck = validatePasswordStrength(input.password);
  if (!passwordCheck.ok) {
    return { ok: false, statusCode: 400, error: passwordCheck.error };
  }

  let requestedUsername: string | null = null;
  if (input.username !== undefined && input.username !== null && String(input.username).trim() !== "") {
    const uCheck = validateProfileInput({ username: input.username });
    if (!uCheck.ok) {
      return { ok: false, statusCode: 400, error: uCheck.error };
    }
    requestedUsername = uCheck.data.username ?? null;
  } else {
    requestedUsername = generateDefaultUsernameBase(nameCheck.value, email);
  }

  if (!isEmailAllowedForInstance(email, params.config)) {
    return { ok: false, statusCode: 400, error: "This email address is not eligible for registration." };
  }

  const genericMessage =
    "If this email address is eligible, we sent a verification link. Check your inbox to activate your account.";
  const now = params.now ?? new Date();
  const cost = params.bcryptCost ?? 12;

  const existing = await params.repo.findUserByEmail(email);
  if (existing) {
    // Run equivalent hash work without disclosing whether the account exists or overwriting OAuth.
    await bcrypt.hash(passwordCheck.value, cost);
    if (!existing.emailVerified && existing.passwordHash && !existing.isBetaRemoved) {
      const rawToken = randomBytes(32).toString("base64url");
      await params.repo.replaceVerificationToken({
        identifier: `verify:${email}`,
        tokenHash: hashOpaqueToken(rawToken),
        expires: new Date(now.getTime() + VERIFY_TOKEN_TTL_MS),
      });
      const verifyUrl = `${params.config.appUrl}/api/auth/verify-email?token=${encodeURIComponent(rawToken)}`;
      await params.mailer.send({
        to: email,
        subject: `Verify your ${params.config.appName} email`,
        text: `Verify your email address to activate your ${params.config.appName} account:\n\n${verifyUrl}\n\nThis link expires in 24 hours. If you did not request this, you can ignore this email.`,
        html: `<p>Verify your email address to activate your ${escapeHtml(params.config.appName)} account:</p><p><a href="${escapeHtml(verifyUrl)}">Verify my email</a></p><p>This link expires in 24 hours. If you did not request this, you can ignore this email.</p>`,
      });
      return { ok: true, statusCode: 200, message: genericMessage, sent: true };
    }
    return { ok: true, statusCode: 200, message: genericMessage, sent: false };
  }

  const passwordHash = await bcrypt.hash(passwordCheck.value, cost);
  await params.repo.createUnverifiedEmailUser({
    email,
    name: nameCheck.value,
    username: requestedUsername,
    passwordHash,
    selfEnrollBeta: params.config.selfEnrollBeta,
  });

  const rawToken = randomBytes(32).toString("base64url");
  await params.repo.replaceVerificationToken({
    identifier: `verify:${email}`,
    tokenHash: hashOpaqueToken(rawToken),
    expires: new Date(now.getTime() + VERIFY_TOKEN_TTL_MS),
  });

  const verifyUrl = `${params.config.appUrl}/api/auth/verify-email?token=${encodeURIComponent(rawToken)}`;
  await params.mailer.send({
    to: email,
    subject: `Verify your ${params.config.appName} email`,
    text: `Verify your email address to activate your ${params.config.appName} account:\n\n${verifyUrl}\n\nThis link expires in 24 hours. If you did not request this, you can ignore this email.`,
    html: `<p>Verify your email address to activate your ${escapeHtml(params.config.appName)} account:</p><p><a href="${escapeHtml(verifyUrl)}">Verify my email</a></p><p>This link expires in 24 hours. If you did not request this, you can ignore this email.</p>`,
  });

  return { ok: true, statusCode: 200, message: genericMessage, sent: true };
}

export async function verifyEmailToken(params: {
  rawToken: string | null | undefined;
  repo: Pick<EmailAuthRepository, "consumeVerificationTokenAndVerifyUser">;
  now?: Date;
}): Promise<{ ok: true; userId: string; email: string } | { ok: false }> {
  const token = params.rawToken?.trim() ?? "";
  if (token.length < 24 || token.length > 128) {
    return { ok: false };
  }
  return params.repo.consumeVerificationTokenAndVerifyUser({
    tokenHash: hashOpaqueToken(token),
    now: params.now ?? new Date(),
  });
}

export async function loginWithEmailPassword(params: {
  rawBody: unknown;
  config: Pick<
    PlatformConfig,
    "emailAuthEnabled" | "appUrl" | "restrictedBeta" | "selfEnrollBeta" | "allowedEmailDomains" | "betaAllowedEmails"
  >;
  repo: Pick<EmailAuthRepository, "findUserByEmail" | "createDatabaseSession">;
  now?: Date;
}): Promise<
  | {
      ok: true;
      statusCode: 200;
      userId: string;
      sessionToken: string;
      expires: Date;
      cookieName: "__Secure-authjs.session-token" | "authjs.session-token";
      secure: boolean;
    }
  | { ok: false; statusCode: 400 | 401 | 403 | 503; error: string }
> {
  if (!params.config.emailAuthEnabled) {
    return { ok: false, statusCode: 503, error: "Email sign-in is not enabled on this deployment." };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { ok: false, statusCode: 400, error: "Sign-in payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  const email = normalizeEmailAddress(input.email);
  const password = typeof input.password === "string" ? input.password : "";
  if (!email || !password || password.length > MAX_PASSWORD_LENGTH) {
    return { ok: false, statusCode: 401, error: "Invalid email or password." };
  }

  const user = await params.repo.findUserByEmail(email);
  const candidateHash = user?.passwordHash ?? DUMMY_BCRYPT_HASH;
  const passwordValid = await bcrypt.compare(password, candidateHash);

  if (!user || !user.passwordHash || !passwordValid) {
    return { ok: false, statusCode: 401, error: "Invalid email or password." };
  }
  if (!user.emailVerified) {
    return {
      ok: false,
      statusCode: 403,
      error: "Please verify your email address using the link we sent before signing in.",
    };
  }
  if (user.isBetaRemoved || !isEmailAllowedForInstance(email, params.config)) {
    return { ok: false, statusCode: 403, error: "This account is not permitted to sign in." };
  }

  const now = params.now ?? new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  const sessionToken = params.config.restrictedBeta ? newBetaSessionToken() : randomUUID();

  await params.repo.createDatabaseSession({
    userId: user.id,
    sessionToken,
    expires,
  });

  const cookieSpec = resolveSessionCookieSpec(params.config.appUrl);
  return {
    ok: true,
    statusCode: 200,
    userId: user.id,
    sessionToken,
    expires,
    ...cookieSpec,
  };
}

export async function requestPasswordReset(params: {
  rawBody: unknown;
  config: Pick<PlatformConfig, "emailAuthEnabled" | "appUrl" | "appName">;
  repo: Pick<EmailAuthRepository, "findUserByEmail" | "replaceVerificationToken">;
  mailer: TransactionalMailer | null;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; message: string; sent: boolean }
  | { ok: false; statusCode: 400 | 503; error: string }
> {
  if (!params.config.emailAuthEnabled || !params.mailer) {
    return { ok: false, statusCode: 503, error: "Email password reset is not enabled on this deployment." };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { ok: false, statusCode: 400, error: "Reset payload must be a JSON object." };
  }

  const email = normalizeEmailAddress((params.rawBody as Record<string, unknown>).email);
  if (!email) {
    return { ok: false, statusCode: 400, error: "Please enter a valid email address." };
  }

  const genericMessage =
    "If an email-and-password account matches that address, we sent a password reset link.";
  const user = await params.repo.findUserByEmail(email);
  if (!user || !user.passwordHash || !user.emailVerified || user.isBetaRemoved) {
    return { ok: true, statusCode: 200, message: genericMessage, sent: false };
  }

  const now = params.now ?? new Date();
  const rawToken = randomBytes(32).toString("base64url");
  await params.repo.replaceVerificationToken({
    identifier: `reset:${email}`,
    tokenHash: hashOpaqueToken(rawToken),
    expires: new Date(now.getTime() + RESET_TOKEN_TTL_MS),
  });

  const resetUrl = `${params.config.appUrl}/signin?resetToken=${encodeURIComponent(rawToken)}`;
  await params.mailer.send({
    to: email,
    subject: `Reset your ${params.config.appName} password`,
    text: `Use this link to reset your ${params.config.appName} password:\n\n${resetUrl}\n\nThis link expires in 1 hour and signs out existing sessions.`,
    html: `<p>Use this link to reset your ${escapeHtml(params.config.appName)} password:</p><p><a href="${escapeHtml(resetUrl)}">Reset my password</a></p><p>This link expires in 1 hour and signs out existing sessions.</p>`,
  });

  return { ok: true, statusCode: 200, message: genericMessage, sent: true };
}

export async function completePasswordReset(params: {
  rawBody: unknown;
  config: Pick<PlatformConfig, "emailAuthEnabled">;
  repo: Pick<EmailAuthRepository, "consumeResetTokenAndUpdatePassword">;
  bcryptCost?: number;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; message: string }
  | { ok: false; statusCode: 400 | 503; error: string }
> {
  if (!params.config.emailAuthEnabled) {
    return { ok: false, statusCode: 503, error: "Email password reset is not enabled on this deployment." };
  }
  if (!params.rawBody || typeof params.rawBody !== "object" || Array.isArray(params.rawBody)) {
    return { ok: false, statusCode: 400, error: "Reset payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  const rawToken = typeof input.token === "string" ? input.token.trim() : "";
  if (rawToken.length < 24 || rawToken.length > 128) {
    return { ok: false, statusCode: 400, error: "Reset link is invalid or expired." };
  }
  const passwordCheck = validatePasswordStrength(input.password);
  if (!passwordCheck.ok) {
    return { ok: false, statusCode: 400, error: passwordCheck.error };
  }

  const passwordHash = await bcrypt.hash(passwordCheck.value, params.bcryptCost ?? 12);
  const result = await params.repo.consumeResetTokenAndUpdatePassword({
    tokenHash: hashOpaqueToken(rawToken),
    passwordHash,
    now: params.now ?? new Date(),
  });
  if (!result.ok) {
    return { ok: false, statusCode: 400, error: "Reset link is invalid or expired." };
  }

  return {
    ok: true,
    statusCode: 200,
    message: "Password updated and all existing sessions signed out. You can now sign in with your new password.",
  };
}
