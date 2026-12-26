import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";
import { evaluateSignInPolicy, newBetaSessionToken, sessionMatchesAccessMode } from "../src/lib/auth-policy.ts";
import { canAccessFeed, canAccessProject, isAdmittedAccount, type EntitlementUser } from "../src/lib/entitlements.ts";

const env = {
  NODE_ENV: "production", PLATFORM_MODE: "hosted", APP_URL: "https://beta.example.org", AUTH_URL: "https://beta.example.org",
  AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture", AUTH_SECRET: "fixture",
  DATABASE_URL: "postgresql://example.invalid/unused", BILLING_PROVIDER: "disabled",
  REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: " One@Example.org, two@example.org ",
};
const beta = loadConfig(env);
const user: EntitlementUser = {
  id: "one", role: "USER", email: "one@example.org", emailVerified: new Date(),
  accountTier: "FREE", hasActiveOfficialSubscription: false,
};
const published = { id: "item", authorId: "two", visibility: "PUBLIC", status: "OPEN" } as const;
const privateItem = { ...published, visibility: "PRIVATE" } as const;
const signIn = { provider: "google", email: user.email, emailVerifiedClaim: true };

test("hosted production defaults closed and a single invalid entry rejects the entire cohort", () => {
  for (const value of [undefined, "", "*", "@example.org", "one@example.org,", "one@example.org,*@example.org", "one@example.org,bad"]) {
    const input = { ...env, REQCORE_ACCESS_MODE: undefined, BETA_ALLOWED_EMAILS: value };
    const config = loadConfig(input);
    assert.equal(config.restrictedBeta, true);
    assert.equal(config.requireAuthToBrowse, true);
    assert.equal(evaluateSignInPolicy(signIn, config).allowed, false);
    assert.equal(isAdmittedAccount(user, config), false);
    assert.equal(canAccessProject(null, published, config), false);
    const readiness = validateRuntimeReadiness(config, input);
    assert.equal(readiness.ready, false);
    assert.doesNotMatch(JSON.stringify(readiness), /one@example.org/);
  }
  assert.throws(() => loadConfig({ ...env, REQCORE_ACCESS_MODE: "typo" }));
  assert.throws(() => loadConfig({ ...env, REQCORE_ACCESS_MODE: "public" }));
});

test("only exact verified Google accounts pass and previously admitted sessions are rechecked", () => {
  assert.equal(validateRuntimeReadiness(beta, env).ready, true);
  assert.equal(evaluateSignInPolicy(signIn, beta).allowed, true);
  assert.equal(isAdmittedAccount(user, beta), true);
  assert.equal(canAccessFeed(user, beta), true);
  assert.equal(canAccessProject(user, published, beta), true);
  for (const override of [{ provider: "github" }, { emailVerifiedClaim: false }, { email: "other@example.org" }, { email: "one+x@example.org" }]) {
    assert.equal(evaluateSignInPolicy({ ...signIn, ...override }, beta).allowed, false);
  }
  const removed = loadConfig({ ...env, BETA_ALLOWED_EMAILS: "two@example.org" });
  assert.equal(isAdmittedAccount(user, removed), false);
  assert.equal(isAdmittedAccount({ ...user, emailVerified: null }, beta), false);
  assert.equal(canAccessFeed(user, removed), false);
  assert.equal(canAccessProject({ ...user, role: "ADMIN" }, privateItem, removed), false);
  assert.equal(canAccessProject(user, { ...privateItem, authorId: user.id }, removed), false);
});

test("restricted private access requires an active verified email grant even for a valid legacy link", () => {
  const invite = { token: "fixture", email: user.email, invitedUserId: user.id };
  const ctx = { invites: [invite], inviteToken: "fixture" };
  assert.equal(canAccessProject(user, privateItem, beta, ctx), true);
  assert.equal(canAccessProject(null, privateItem, beta, ctx), false);
  for (const override of [{ email: null }, { email: null, invitedUserId: null }, { invitedUserId: "else" }, { revokedAt: new Date() }, { expiresAt: new Date(0) }]) {
    assert.equal(canAccessProject(user, privateItem, beta, { ...ctx, invites: [{ ...invite, ...override }] }), false);
  }
});

test("beta rejects preview conflicts and keeps billing, development sign-in and uploads off", () => {
  const input = { ...env, IMAGE_UPLOADS_ENABLED: "true", BILLING_PROVIDER: "mock",
    ALLOW_READ_ONLY_PREVIEW: "true", REQUIRE_AUTH_TO_BROWSE: "false", AUTH_DEV_LOGIN: "true" };
  const config = loadConfig(input);
  assert.equal(validateRuntimeReadiness(config, input).ready, false);
  assert.equal(config.authDevLogin, false);
  assert.equal(config.imageUploadsEnabled, false);
  assert.equal(config.billingProvider, "disabled");
  assert.equal(config.requireAuthToBrowse, true);
  assert.equal(canAccessFeed(null, config), false);
  assert.equal(isAdmittedAccount(user, config), false);
  assert.equal(evaluateSignInPolicy(signIn, config).allowed, false);
});

test("public launch and zero-provider preview retain separate access semantics", () => {
  const launch = loadConfig({ ...env, BETA_ALLOWED_EMAILS: undefined, REQCORE_ACCESS_MODE: "public" });
  assert.equal(canAccessProject(null, published, launch), true);
  assert.equal(loadConfig({ ...env, REQCORE_ACCESS_MODE: "public",
    BETA_ALLOWED_EMAILS: undefined, IMAGE_UPLOADS_ENABLED: "true" }).imageUploadsEnabled, false);
  assert.equal(canAccessFeed(null, launch), true);
  assert.equal(canAccessFeed(null, loadConfig({ ...env, BETA_ALLOWED_EMAILS: undefined, REQCORE_ACCESS_MODE: "public", REQUIRE_AUTH_TO_BROWSE: "true" })), false);
  assert.equal(canAccessProject(null, privateItem, launch, { invites: [{ token: "fixture" }], inviteToken: "fixture" }), true);
  const preview = loadConfig({ NODE_ENV: "production", ALLOW_READ_ONLY_PREVIEW: "true", BILLING_PROVIDER: "disabled" });
  assert.equal(canAccessFeed(null, preview), true);
  assert.equal(isAdmittedAccount(user, preview), false);
});

test("pre-beta sessions cannot cross into restricted beta even for an eligible verified email", () => {
  const launch = loadConfig({ REQCORE_ACCESS_MODE: "public" });
  const generated = newBetaSessionToken();
  assert.equal(sessionMatchesAccessMode("legacy-fixture", beta), false);
  assert.equal(sessionMatchesAccessMode("legacy-fixture", launch), true);
  assert.equal(sessionMatchesAccessMode(generated, beta), true);
  assert.equal(sessionMatchesAccessMode(generated, launch), false);
  assert.equal(sessionMatchesAccessMode(generated, { ...beta, enabledSsoProviders: [] }), false);
  assert.equal(sessionMatchesAccessMode(generated, { ...beta, allowReadOnlyPreview: true }), false);
});

test("hosted SSO requires a canonical HTTPS callback origin even with host trust", () => {
  for (const AUTH_URL of [undefined, "https://beta.example.org/unrelated", "https://other.example.org", "https://beta.example.org?draft"]) {
    const input = { ...env, AUTH_URL, AUTH_TRUST_HOST: "true" };
    assert.equal(validateRuntimeReadiness(loadConfig(input), input).ready, false);
  }
  const local = { ...env, APP_URL: "http://localhost:3000", AUTH_URL: "http://localhost:3000" };
  assert.equal(validateRuntimeReadiness(loadConfig(local), local).ready, false);
});
