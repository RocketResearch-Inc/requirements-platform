/**
 * Browser-origin checks for API mutations and server action forms. Auth.js still verifies its
 * own CSRF tokens and OAuth callbacks. Webhooks handle their own authentication.
 */

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface SameOriginCheckResult {
  allowed: boolean;
  reason?: string;
}

export function validateSameOriginMutation(
  request: Pick<Request, "method" | "url" | "headers">,
  env: Record<string, string | undefined> = process.env,
): SameOriginCheckResult {
  const method = request.method.toUpperCase();
  if (SAFE_METHODS.has(method)) {
    return { allowed: true };
  }

  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return { allowed: false, reason: "Invalid request URL." };
  }

  const pathname = url.pathname.replace(/\/+/g, "/");
  if (pathname === "/api/webhooks/stripe" || pathname.startsWith("/api/auth/callback/")) {
    return { allowed: true };
  }

  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (fetchSite === "cross-site" || fetchSite === "same-site") {
    return { allowed: false, reason: "Cross-origin state-changing API requests are forbidden." };
  }

  const origin = request.headers.get("origin");
  if (origin === null) {
    if (request.headers.has("cookie") && fetchSite !== "same-origin") {
      return { allowed: false, reason: "Cookie-authenticated API requests require a same-origin request." };
    }
    return { allowed: true };
  }

  // The public origin comes from deployment configuration when provided. Never
  // use caller-supplied forwarding headers to add origins to this check.
  const configuredUrl = env.APP_URL?.trim() || env.AUTH_URL?.trim() || env.NEXTAUTH_URL?.trim() || env.RENDER_EXTERNAL_URL?.trim();
  let expectedOrigin: string;
  try {
    expectedOrigin = configuredUrl ? new URL(configuredUrl).origin : url.origin;
  } catch {
    return { allowed: false, reason: "Invalid application URL." };
  }

  if (expectedOrigin === "null" || origin !== expectedOrigin) {
    return { allowed: false, reason: "Cross-origin API mutation is forbidden." };
  }

  return { allowed: true };
}
