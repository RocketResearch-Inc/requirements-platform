/**
 * Pure, framework-independent Auth/SSO policy helpers.
 * Used by src/lib/auth.ts and directly tested offline with `node --test`.
 */

import type { PlatformConfig } from "./config.ts";
import { isEmailAllowedForInstance } from "./entitlements.ts";

// This prefix is part of the opaque, server-generated database key. A renamed
// browser cookie alone would still allow replay of a pre-beta session row.
const BETA_SESSION_PREFIX = "reqcore-beta-v1-";

export function newBetaSessionToken(): string {
  return BETA_SESSION_PREFIX + crypto.randomUUID();
}

export function sessionMatchesAccessMode(
  value: string,
  config: Pick<PlatformConfig, "restrictedBeta" | "enabledSsoProviders" | "allowReadOnlyPreview"> & {
    emailAuthEnabled?: boolean;
  },
): boolean {
  if (config.allowReadOnlyPreview) return false;
  const betaToken = value.startsWith(BETA_SESSION_PREFIX);
  const hasInteractiveAuth = config.enabledSsoProviders.length > 0 || Boolean(config.emailAuthEnabled);
  return config.restrictedBeta ? betaToken && hasInteractiveAuth : !betaToken;
}

export interface SignInPolicyInput {
  provider: string;
  email: string | null | undefined;
  /** Value returned by OAuth/OIDC profile (`email_verified`), if provided. */
  emailVerifiedClaim?: boolean;
}

export interface SignInPolicyResult {
  allowed: boolean;
  reason?: string;
}

/**
 * Google OIDC sign-in and display profile parameters:
 * - Only basic sign-in scopes (`openid email profile`) — zero sensitive/restricted Google API scopes.
 * - `access_type: "online"` does not request offline access.
 * - `prompt: "select_account"` lets users explicitly choose which Google account to sign in with.
 */
export const GOOGLE_MINIMAL_AUTH_PARAMS = {
  scope: "openid email profile",
  prompt: "select_account",
  access_type: "online",
  include_granted_scopes: "false",
} as const;
export const GOOGLE_AUTH_CHECKS = ["pkce", "state", "nonce"] as const;

export function getVerifiedGoogleEmail(
  profile: { email?: unknown; email_verified?: unknown } | undefined,
  accountEmail: string | null | undefined,
): string | null {
  if (profile?.email_verified !== true || typeof profile.email !== "string") return null;
  const email = normalizeSignInEmail(profile.email);
  return email === normalizeSignInEmail(accountEmail) ? email : null;
}

function normalizeSignInEmail(value: string | null | undefined): string | null {
  const email = value?.trim().toLowerCase();
  return email && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

interface SessionProfile {
  name?: string | null;
  email?: string | null;
  image?: string | null;
}

/** Auth.js supplies the database session row and full user record to its callback. */
export function toPublicSession(session: { expires: string | Date; user?: SessionProfile }, userId?: string) {
  const expires = session.expires instanceof Date ? session.expires.toISOString() : session.expires;
  if (!session.user) return { expires };

  const { name, email, image } = session.user;
  return { expires, user: { id: userId, name, email, image } };
}

export interface MinimalLinkedAccountInput {
  userId: string;
  type: string;
  provider: string;
  providerAccountId: string;
  scope?: string | null;
  access_token?: string | null;
  refresh_token?: string | null;
  id_token?: string | null;
  expires_at?: number | null;
  token_type?: string | null;
  session_state?: string | null;
  [key: string]: unknown;
}

/**
 * Strips unnecessary OAuth bearer/identity tokens (`access_token`, `refresh_token`,
 * `id_token`, `expires_at`, `token_type`, `session_state`) before writing to the
 * PostgreSQL `Account` table. Requirements uses Google/OIDC strictly for authentication
 * identity binding and NEVER calls Google APIs on a user's behalf after sign-in, so
 * retaining bearer/ID tokens at rest would create unnecessary credential exposure.
 */
export function sanitizeLinkedAccountForStorage(account: MinimalLinkedAccountInput): {
  userId: string;
  type: string;
  provider: string;
  providerAccountId: string;
  scope: string | null;
  access_token: null;
  refresh_token: null;
  id_token: null;
  expires_at: null;
  token_type: null;
  session_state: null;
} {
  return {
    userId: account.userId,
    type: account.type,
    provider: account.provider,
    providerAccountId: account.providerAccountId,
    scope: typeof account.scope === "string" && account.scope.trim().length > 0 ? account.scope.trim() : null,
    access_token: null,
    refresh_token: null,
    id_token: null,
    expires_at: null,
    token_type: null,
    session_state: null,
  };
}

/**
 * Resolves the Auth.js session strategy:
 * - Production & standard OAuth/OIDC always use revocable "database" sessions.
 * - Local dev with AUTH_DEV_LOGIN=true uses "jwt" because Auth.js v5 Credentials
 *   providers do not persist database Session rows.
 */
export function resolveSessionStrategy(config: PlatformConfig): "database" | "jwt" {
  return config.authDevLogin ? "jwt" : "database";
}

/**
 * Narrowly skips Auth.js host-header session lookup ONLY when the instance is
 * explicitly opted into zero-SSO read-only preview mode. Prevents `UntrustedHost`
 * 500s on public pages and public JSON routes behind reverse proxies (e.g., Render)
 * when `AUTH_TRUST_HOST=false`, while always returning anonymous (`null`) so every
 * authenticated write endpoint still fails closed with 401.
 *
 * Normal production and any configuration with >= 1 auth provider NEVER short-circuit.
 */
export function shouldShortCircuitAnonymousSession(
  config: Pick<PlatformConfig, "allowReadOnlyPreview" | "enabledSsoProviders">,
): boolean {
  return config.allowReadOnlyPreview === true && config.enabledSsoProviders.length === 0;
}

const AUTH_NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

/**
 * Narrowly handles `/api/auth/*` ONLY in zero-SSO read-only preview mode so
 * direct hits to `/api/auth/session` or `/api/auth/providers` do not 500 with
 * Auth.js `UntrustedHost` behind Render while all sign-in/write auth routes
 * fail closed (`503`). Active auth routes delegate to Auth.js with Google
 * authorization parameters fixed by the provider configuration.
 */
export async function dispatchAuthRouteRequest<TReq extends Request>(
  request: TReq,
  config: Pick<PlatformConfig, "allowReadOnlyPreview" | "enabledSsoProviders">,
  fallback: (req: TReq) => Promise<Response> | Response,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+/g, "/").replace(/\/$/, "");

  if (!shouldShortCircuitAnonymousSession(config)) {
    // Auth.js lets sign-in query parameters override provider defaults. The
    // supported client sends its CSRF token and callback URL in the POST body.
    if (request.method === "POST" && pathname === "/api/auth/signin/google" && url.search) {
      return Response.json(
        { error: "Google sign-in does not accept authorization query parameters." },
        { status: 400, headers: AUTH_NO_STORE_HEADERS },
      );
    }
    return fallback(request);
  }

  if (request.method === "GET" && pathname === "/api/auth/session") {
    return Response.json(null, { status: 200, headers: AUTH_NO_STORE_HEADERS });
  }
  if (request.method === "GET" && pathname === "/api/auth/providers") {
    return Response.json({}, { status: 200, headers: AUTH_NO_STORE_HEADERS });
  }

  return Response.json(
    { error: "Authentication is disabled in read-only preview mode." },
    { status: 503, headers: AUTH_NO_STORE_HEADERS },
  );
}

/**
 * Enforces instance-level SSO sign-in rules:
 * 1. An email address is always required.
 * 2. If ALLOWED_EMAIL_DOMAINS is set (e.g. self-hosted workplace), the email domain must match.
 * 3. For OAuth/OIDC providers that explicitly report `email_verified: false`, deny sign-in
 *    to prevent unverified email account takeover.
 */
export function evaluateSignInPolicy(
  input: SignInPolicyInput,
  config: PlatformConfig,
): SignInPolicyResult {
  if (
    config.allowReadOnlyPreview ||
    (config.restrictedBeta &&
      ((input.provider !== "google" && input.provider !== "github") ||
        !config.enabledSsoProviders.includes(input.provider)))
  ) {
    return { allowed: false, reason: "Sign-in is unavailable for this provider." };
  }
  const email = normalizeSignInEmail(input.email);
  if (!email) {
    return { allowed: false, reason: "A valid email address is required to sign in." };
  }

  if (input.provider === "google" && input.emailVerifiedClaim !== true) {
    return {
      allowed: false,
      reason: "Google sign-in requires a verified Google email address.",
    };
  }

  if (input.provider !== "dev-credentials" && input.emailVerifiedClaim === false) {
    return {
      allowed: false,
      reason: "Your SSO provider did not verify this email address.",
    };
  }

  if (!isEmailAllowedForInstance(email, config)) {
    return {
      allowed: false,
      reason: "This account is not permitted on this instance.",
    };
  }

  return { allowed: true };
}
