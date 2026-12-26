import { NextResponse, type NextRequest } from "next/server";
import { fromBetaEdge } from "@/lib/beta-access";
import { getConfig } from "@/lib/config";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { buildPreviewRobotsHeaders } from "@/lib/preview-headers";

/**
 * Next.js 16 proxy enforcing:
 * 1. Same-origin CSRF defense-in-depth on mutations, including server actions (`403`).
 * 2. Defensive security headers (`X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`).
 * 3. `X-Robots-Tag: noindex, nofollow, noarchive` when `ALLOW_READ_ONLY_PREVIEW=true`
 *    (crawler politeness only, never access control).
 */
export function proxy(request: NextRequest) {
  const config = getConfig();
  const edgeRequired = config.selfEnrollBeta && process.env.NODE_ENV === "production";
  const probe = request.nextUrl.pathname === "/api/health" && ["GET", "HEAD"].includes(request.method);
  if (edgeRequired && !probe && !fromBetaEdge(request.headers, config.appUrl, process.env.REQCORE_ORIGIN_KEY)) {
    return new NextResponse(null, { status: 403, headers: { "Cache-Control": "private, no-store" } });
  }
  const originCheck = validateSameOriginMutation(request, process.env);
  if (!originCheck.allowed) {
    return NextResponse.json(
      { error: originCheck.reason ?? "Cross-origin request rejected." },
      {
        status: 403,
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
          Vary: "Origin, Sec-Fetch-Site, Cookie",
        },
      },
    );
  }

  const forwarded = new Headers(request.headers);
  forwarded.delete("x-reqcore-origin-key");
  if (edgeRequired) {
    forwarded.set("x-forwarded-host", new URL(config.appUrl).host);
    forwarded.set("x-forwarded-proto", "https");
  }
  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy",
    request.nextUrl.searchParams.has("invite") || request.nextUrl.pathname.startsWith("/api/auth/")
      ? "no-referrer" : "strict-origin-when-cross-origin");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (process.env.NODE_ENV === "production" && config.appUrl.startsWith("https://")) {
    response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  const formActions = [
    "'self'",
    "https://accounts.google.com",
    "https://github.com",
    "https://login.microsoftonline.com",
    "https://checkout.stripe.com",
    "https://billing.stripe.com",
  ];
  const oidcIssuer = process.env.AUTH_OIDC_ISSUER?.trim();
  if (oidcIssuer) {
    try {
      const origin = new URL(oidcIssuer).origin;
      if (!formActions.includes(origin)) formActions.push(origin);
    } catch {
      // Invalid issuer URL is rejected by config readiness checks.
    }
  }
  response.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "frame-ancestors 'none'",
      "img-src 'self' data: blob: https:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-inline'",
      "connect-src 'self'",
      `form-action ${formActions.join(" ")}`,
    ].join("; "),
  );

  const { restrictedBeta } = config;
  if (restrictedBeta) response.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  const path = request.nextUrl.pathname;
  if ((!path.startsWith("/_next/static/") && (restrictedBeta || path === "/" || path === "/explore" || request.nextUrl.searchParams.has("invite"))) ||
      path.startsWith("/api/") || path === "/account" || path === "/signin" ||
      path.startsWith("/projects/") || path.startsWith("/admin/")) {
    response.headers.set("Cache-Control", "private, no-store, max-age=0");
    response.headers.append("Vary", "Cookie");
  }

  const previewHeaders = buildPreviewRobotsHeaders(process.env);
  for (const [key, value] of Object.entries(previewHeaders)) {
    response.headers.set(key, value);
  }
  return response;
}
