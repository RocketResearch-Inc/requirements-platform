import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { it } from "node:test";
import { pathToFileURL } from "node:url";
import {
  dispatchAuthRouteRequest,
  GOOGLE_AUTH_CHECKS,
  GOOGLE_MINIMAL_AUTH_PARAMS,
  sanitizeLinkedAccountForStorage,
  toPublicSession,
} from "../src/lib/auth-policy.ts";
import { validateSameOriginMutation } from "../src/lib/csrf-origin.ts";

const appOrigin = "https://app.example.invalid";
const providerOrigin = "https://provider.example.invalid";
const active: Parameters<typeof dispatchAuthRouteRequest>[1] = { allowReadOnlyPreview: false, enabledSsoProviders: ["google"] };
const preview = { allowReadOnlyPreview: true, enabledSsoProviders: [] };

// Exercise the Auth.js version used by NextAuth with native Request fixtures.
// No server, database, environment file, or outbound provider request is used.
const require = createRequire(import.meta.url);
const nextAuthRequire = createRequire(require.resolve("next-auth/package.json"));
const { Auth, customFetch } = await import(pathToFileURL(nextAuthRequire.resolve("@auth/core")).href);
const { default: Google } = await import(pathToFileURL(nextAuthRequire.resolve("@auth/core/providers/google")).href);
const authDefaults = {
  basePath: "/api/auth",
  secret: "synthetic-secret-only-for-unit-tests",
  trustHost: true,
  logger: { error() {} },
};

it("pins the Google authorization parameters and retains Auth.js CSRF and OAuth checks", async () => {
  const config = {
    ...authDefaults,
    providers: [Google({
      clientId: "synthetic-client",
      checks: [...GOOGLE_AUTH_CHECKS],
      authorization: { url: `${providerOrigin}/authorize`, params: GOOGLE_MINIMAL_AUTH_PARAMS },
      [customFetch]: () => assert.fail("Unexpected outbound request"),
    })],
  };
  const fallback = (request: Request): Promise<Response> => Auth(request, config);
  const csrfResponse = await fallback(new Request(`${appOrigin}/api/auth/csrf`));
  const { csrfToken } = await csrfResponse.json();
  const csrfCookie = csrfResponse.headers.getSetCookie().find((cookie) => cookie.startsWith("__Host-authjs.csrf-token="));
  assert.ok(csrfCookie);

  const start = (path: string, body = new URLSearchParams()) => dispatchAuthRouteRequest(
    new Request(`${appOrigin}${path}`, { method: "POST", headers: { cookie: csrfCookie.split(";")[0] }, body }),
    active,
    fallback,
  );

  const missingCsrf = await start("/api/auth/signin/google");
  assert.equal(new URL(missingCsrf.headers.get("Location")!).origin, appOrigin);
  assert.equal(new URL(missingCsrf.headers.get("Location")!).searchParams.get("error"), "MissingCSRF");

  const body = new URLSearchParams({ csrfToken, callbackUrl: "/account" });
  for (const path of [
    "/api/auth/signin/google?scope=synthetic-extra",
    "/api/auth/signin/google/?access_type=offline",
    "/api/auth//signin//google?include_granted_scopes=true",
  ]) {
    const rejected = await start(path, body);
    assert.equal(rejected.status, 400);
    assert.equal(rejected.headers.get("Location"), null);
  }

  // Form fields stay in the Auth.js callback/CSRF context and cannot set OAuth parameters.
  body.set("scope", "synthetic-extra");
  body.set("access_type", "offline");
  const accepted = await start("/api/auth/signin/google", body);
  const authorizationUrl = new URL(accepted.headers.get("Location")!);
  assert.equal(authorizationUrl.origin, providerOrigin);
  for (const [name, value] of Object.entries(GOOGLE_MINIMAL_AUTH_PARAMS)) {
    assert.equal(authorizationUrl.searchParams.get(name), value);
  }
  assert.equal(authorizationUrl.searchParams.get("redirect_uri"), `${appOrigin}/api/auth/callback/google`);
  assert.equal(authorizationUrl.searchParams.get("response_type"), "code");
  assert.equal(authorizationUrl.searchParams.get("code_challenge_method"), "S256");
  assert.ok(authorizationUrl.searchParams.get("state"));
  assert.ok(authorizationUrl.searchParams.get("nonce"));
});

it("keeps the database session token and private user fields out of the session JSON", async () => {
  const user = {
    id: "user-fixture",
    name: "Synthetic Account",
    email: "fixture@example.invalid",
    image: null,
    passwordHash: "synthetic-private-field",
    stripeCustomerId: "synthetic-private-billing-id",
    role: "ADMIN",
  };
  const sessionToken = "synthetic-session-token";
  const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  const adapter = {
    createUser: () => assert.fail("Unexpected account creation"),
    getUser: () => assert.fail("Unexpected account lookup"),
    getUserByEmail: () => assert.fail("Unexpected email lookup"),
    getUserByAccount: () => assert.fail("Unexpected account link lookup"),
    updateUser: () => assert.fail("Unexpected account update"),
    linkAccount: () => assert.fail("Unexpected account link"),
    createSession: () => assert.fail("Unexpected session creation"),
    updateSession: () => assert.fail("Unexpected session update"),
    deleteSession: () => assert.fail("Unexpected session removal"),
    getSessionAndUser: (cookie: string) => cookie === sessionToken
      ? { user, session: { id: "session-row-id", sessionToken, userId: user.id, expires } }
      : null,
  };
  const config = {
    ...authDefaults,
    providers: [],
    adapter,
    session: { strategy: "database" },
    callbacks: {
      session: ({ session, user }: { session: Parameters<typeof toPublicSession>[0]; user: { id: string } }) =>
        toPublicSession(session, user.id),
    },
  };
  const currentSession = (cookie: string) => Auth(new Request(`${appOrigin}/api/auth/session`, {
    headers: { cookie: `__Secure-authjs.session-token=${cookie}` },
  }), config);

  const accepted = await currentSession(sessionToken);
  assert.match(accepted.headers.get("Cache-Control") ?? "", /no-store/);
  assert.match(accepted.headers.get("Set-Cookie") ?? "", /HttpOnly.*Secure.*SameSite=Lax/i);
  assert.deepEqual(await accepted.json(), {
    expires: expires.toISOString(),
    user: { id: user.id, name: user.name, email: user.email, image: user.image },
  });
  const revoked = await currentSession("synthetic-revoked-token");
  assert.equal(await revoked.json(), null);
});

it("persists link identifiers and scope without provider credentials", () => {
  const account = sanitizeLinkedAccountForStorage({
    userId: "user-fixture",
    type: "oidc",
    provider: "google",
    providerAccountId: "provider-user-fixture",
    scope: " openid email profile ",
    access_token: "synthetic-access-token",
    refresh_token: "synthetic-refresh-token",
    id_token: "synthetic-id-token",
    expires_at: 1234,
    token_type: "Bearer",
    session_state: "synthetic-provider-session",
    unexpectedField: "synthetic-extra-token",
  });
  assert.deepEqual(account, {
    userId: "user-fixture",
    type: "oidc",
    provider: "google",
    providerAccountId: "provider-user-fixture",
    scope: "openid email profile",
    access_token: null,
    refresh_token: null,
    id_token: null,
    expires_at: null,
    token_type: null,
    session_state: null,
  });
});

it("enforces the configured origin for cookie-bearing API mutations", () => {
  const headers = { cookie: "synthetic-session=fixture" };
  const check = (path: string, requestHeaders: HeadersInit) => validateSameOriginMutation(
    new Request(`http://internal.example.invalid${path}`, { method: "POST", headers: requestHeaders }),
    { APP_URL: appOrigin, RENDER_EXTERNAL_URL: "https://render-alias.example.invalid" },
  ).allowed;

  assert.equal(check("/api/projects", { ...headers, origin: appOrigin }), true);
  assert.equal(check("/api/projects", { ...headers, "sec-fetch-site": "same-origin" }), true);
  assert.equal(check("/api/projects", headers), false);
  assert.equal(check("/api/projects", { ...headers, origin: `${appOrigin}/not-an-origin` }), false);
  assert.equal(check("/api/projects", { ...headers, origin: "null" }), false);
  assert.equal(check("/api/projects", { ...headers, origin: "https://render-alias.example.invalid" }), false);
  assert.equal(check("/api/projects", {
    ...headers,
    origin: "https://other.example.invalid",
    "x-forwarded-host": "other.example.invalid",
    "x-forwarded-proto": "https",
  }), false);
  assert.equal(check("/api/auth/session", { ...headers, "sec-fetch-site": "same-site" }), false);
  assert.equal(check("/api/auth/signout", { ...headers, "sec-fetch-site": "cross-site" }), false);
  assert.equal(check("/api/auth/callback/google", { origin: providerOrigin, "sec-fetch-site": "cross-site" }), true);
  assert.equal(check("/api/webhooks/stripe", { origin: providerOrigin }), true);
});

it("preserves anonymous read-only preview responses and blocks sign-in there", async () => {
  const fallback = () => assert.fail("Preview unexpectedly reached Auth.js");
  const session = await dispatchAuthRouteRequest(new Request(`${appOrigin}/api/auth/session`), preview, fallback);
  assert.equal(await session.json(), null);
  const providers = await dispatchAuthRouteRequest(new Request(`${appOrigin}/api/auth/providers`), preview, fallback);
  assert.deepEqual(await providers.json(), {});
  const signIn = await dispatchAuthRouteRequest(
    new Request(`${appOrigin}/api/auth/signin/google`, { method: "POST" }), preview, fallback,
  );
  assert.equal(signIn.status, 503);
  assert.match(signIn.headers.get("Cache-Control") ?? "", /no-store/);
});
