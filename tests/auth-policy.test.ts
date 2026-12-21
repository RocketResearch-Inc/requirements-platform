import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { evaluateSignInPolicy, getVerifiedGoogleEmail, resolveSessionStrategy } from "../src/lib/auth-policy.ts";
import { loadConfig } from "../src/lib/config.ts";

describe("auth & SSO policy", () => {
  it("uses jwt only when local dev login is active and revocable database sessions otherwise", () => {
    const devCfg = loadConfig({ NODE_ENV: "development", AUTH_DEV_LOGIN: "true" });
    const prodCfg = loadConfig({ NODE_ENV: "production", AUTH_DEV_LOGIN: "true" });
    const oauthOnlyCfg = loadConfig({
      NODE_ENV: "development",
      AUTH_DEV_LOGIN: "false",
      AUTH_GOOGLE_ID: "id",
      AUTH_GOOGLE_SECRET: "sec",
    });

    assert.equal(resolveSessionStrategy(devCfg), "jwt");
    assert.equal(resolveSessionStrategy(prodCfg), "database");
    assert.equal(resolveSessionStrategy(oauthOnlyCfg), "database");
  });

  it("blocks unverified OAuth emails and disallowed workplace email domains", () => {
    const selfHostedCfg = loadConfig({
      PLATFORM_MODE: "self-hosted",
      ALLOWED_EMAIL_DOMAINS: "company.example",
    });

    assert.equal(
      evaluateSignInPolicy(
        { provider: "google", email: "alice@company.example", emailVerifiedClaim: true },
        selfHostedCfg,
      ).allowed,
      true,
    );

    assert.equal(
      evaluateSignInPolicy(
        { provider: "google", email: "alice@company.example", emailVerifiedClaim: false },
        selfHostedCfg,
      ).allowed,
      false,
    );

    assert.equal(
      evaluateSignInPolicy(
        { provider: "oidc", email: "outsider@external.example", emailVerifiedClaim: true },
        selfHostedCfg,
      ).allowed,
      false,
    );

    assert.equal(
      evaluateSignInPolicy({ provider: "github", email: "" }, selfHostedCfg).allowed,
      false,
    );
  });

  it("requires a valid email and an affirmative Google verification claim", () => {
    const config = loadConfig({});
    const email = "fixture@example.invalid";
    assert.equal(getVerifiedGoogleEmail({ email: " Fixture@Example.invalid ", email_verified: true }, email), email);
    assert.equal(getVerifiedGoogleEmail({ email, email_verified: "true" }, email), null);
    assert.equal(getVerifiedGoogleEmail({ email_verified: true }, email), null);
    assert.equal(getVerifiedGoogleEmail({ email: "fixture@@example.invalid", email_verified: true }, email), null);
    const changedEmail = getVerifiedGoogleEmail({ email: "changed@example.invalid", email_verified: true }, email);
    assert.equal(evaluateSignInPolicy({ provider: "google", email: changedEmail, emailVerifiedClaim: true }, config).allowed, false);
    assert.equal(evaluateSignInPolicy({ provider: "github", email: "@example.invalid" }, config).allowed, false);
  });
});
