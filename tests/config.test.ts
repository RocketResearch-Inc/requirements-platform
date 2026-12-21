import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";

describe("loadConfig", () => {
  it("defaults to hosted mode with mock billing and no SSO providers when env is empty", () => {
    const cfg = loadConfig({});
    assert.equal(cfg.platformMode, "hosted");
    assert.equal(cfg.billingProvider, "mock");
    assert.equal(cfg.platformFeeBps, 500);
    assert.equal(cfg.requireAuthToBrowse, false);
    assert.equal(cfg.imageUploadsEnabled, false);
    assert.deepEqual(cfg.allowedEmailDomains, []);
    assert.deepEqual(cfg.enabledSsoProviders, []);
  });

  it("defaults self-hosted mode to disabled billing and parses allowed domains", () => {
    const cfg = loadConfig({
      PLATFORM_MODE: "self-hosted",
      REQUIRE_AUTH_TO_BROWSE: "true",
      ALLOWED_EMAIL_DOMAINS: "Company.example, @subsidiary.example ",
    });
    assert.equal(cfg.platformMode, "self-hosted");
    assert.equal(cfg.billingProvider, "disabled");
    assert.equal(cfg.requireAuthToBrowse, true);
    assert.deepEqual(cfg.allowedEmailDomains, ["company.example", "subsidiary.example"]);
  });

  it("rejects stripe billing in self-hosted mode", () => {
    assert.throws(
      () => loadConfig({ PLATFORM_MODE: "self-hosted", BILLING_PROVIDER: "stripe" }),
      /only supported when PLATFORM_MODE="hosted"/,
    );
  });

  it("discovers configured SSO providers dynamically and blocks AUTH_DEV_LOGIN in production", () => {
    const devCfg = loadConfig({
      NODE_ENV: "development",
      AUTH_DEV_LOGIN: "true",
      AUTH_GOOGLE_ID: "g-id",
      AUTH_GOOGLE_SECRET: "g-secret",
      AUTH_GITHUB_ID: "gh-id",
      AUTH_GITHUB_SECRET: "gh-secret",
      AUTH_OIDC_ISSUER: "https://idp.example.com",
      AUTH_OIDC_CLIENT_ID: "oidc-id",
      AUTH_OIDC_CLIENT_SECRET: "oidc-secret",
      AUTH_OIDC_NAME: "Acme SSO",
    });
    assert.deepEqual(devCfg.enabledSsoProviders, ["google", "github", "oidc", "dev-credentials"]);
    assert.equal(devCfg.oidcDisplayName, "Acme SSO");

    const prodCfg = loadConfig({
      NODE_ENV: "production",
      AUTH_DEV_LOGIN: "true",
    });
    assert.equal(prodCfg.authDevLogin, false);
    assert.deepEqual(prodCfg.enabledSsoProviders, []);
  });

  it("validates APP_URL protocol and reports production readiness errors accurately", () => {
    assert.throws(() => loadConfig({ APP_URL: "ftp://example.com" }), /Protocol must be http: or https:/);

    const prodEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "hosted",
      BILLING_PROVIDER: "stripe",
    };
    const readiness = validateRuntimeReadiness(loadConfig(prodEnv), prodEnv);
    assert.equal(readiness.ready, false);
    assert.ok(readiness.errors.some((e) => e.includes("AUTH_SECRET")));
    assert.ok(readiness.errors.some((e) => e.includes("STRIPE_SECRET_KEY")));

    const selfHostedReadyEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "self-hosted",
      DATABASE_URL: "postgresql://requirements:secret@postgres:5432/requirements?schema=public",
      AUTH_SECRET: "test-secret-placeholder",
      AUTH_OIDC_ISSUER: "https://idp.example.invalid",
      AUTH_OIDC_CLIENT_ID: "cid",
      AUTH_OIDC_CLIENT_SECRET: "csec",
    };
    const selfHostedReadiness = validateRuntimeReadiness(
      loadConfig(selfHostedReadyEnv),
      selfHostedReadyEnv,
    );
    assert.equal(selfHostedReadiness.ready, true);
    assert.deepEqual(selfHostedReadiness.errors, []);
  });
});
