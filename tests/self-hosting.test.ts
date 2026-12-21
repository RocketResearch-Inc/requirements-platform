import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";

const ROOT = resolve(import.meta.dirname, "..");
describe("self-hosting configuration", () => {
  it("catches production lockout, missing DATABASE_URL, invalid URLs, and half-configured SSO", () => {
    const partialEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "self-hosted",
      DATABASE_URL: "mysql://bad-scheme",
      AUTH_SECRET: "sample-secret-only-for-unit-test",
      AUTH_GOOGLE_ID: "google-id-only",
      AUTH_OIDC_ISSUER: "not-a-url",
      AUTH_OIDC_CLIENT_ID: "oidc-only",
    };

    const readiness = validateRuntimeReadiness(loadConfig(partialEnv), partialEnv);
    assert.equal(readiness.ready, false);
    assert.ok(readiness.errors.some((e) => e.includes("DATABASE_URL")));
    assert.ok(readiness.errors.some((e) => e.includes("AUTH_GOOGLE_SECRET")));
    assert.ok(readiness.errors.some((e) => e.includes("AUTH_OIDC_CLIENT_SECRET")));
    assert.ok(readiness.errors.some((e) => e.includes("AUTH_OIDC_ISSUER")));
    assert.ok(readiness.errors.some((e) => e.includes("At least one SSO provider")));
  });

  it("warns when self-hosted mode sets BILLING_PROVIDER=mock instead of disabled", () => {
    const env = {
      PLATFORM_MODE: "self-hosted",
      BILLING_PROVIDER: "mock",
      AUTH_DEV_LOGIN: "true",
    };
    const readiness = validateRuntimeReadiness(loadConfig(env), env);
    assert.equal(readiness.ready, true);
    assert.ok(readiness.warnings.some((w) => w.includes('BILLING_PROVIDER="disabled"')));
  });
});
