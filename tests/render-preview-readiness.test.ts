import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildSiteMetadata } from "../src/lib/account-summary.ts";
import { dispatchAuthRouteRequest, shouldShortCircuitAnonymousSession } from "../src/lib/auth-policy.ts";
import { createBillingProvider } from "../src/lib/billing/index.ts";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";
import { handlePostProjectImage } from "../src/lib/image-route-handlers.ts";
import { createLocalFileImageStore } from "../src/lib/image-storage.ts";
import { buildPreviewRobotsHeaders, createCachedHealthProbe } from "../src/lib/preview-headers.ts";
import { createProjectWithRequirements } from "../src/lib/projects-service.ts";
import { POST as stripeWebhookPost } from "../src/app/api/webhooks/stripe/route.ts";

describe("Render free hosted preview readiness & fail-closed boundaries", () => {
  it("falls back to RENDER_EXTERNAL_URL only under Render preview guards and blocks loopback APP_URL", () => {
    const renderEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "hosted",
      RENDER: "true",
      RENDER_EXTERNAL_URL: "https://fixture-preview.onrender.com",
      DATABASE_URL: "postgresql://placeholder:placeholder@dpg-example.render.com/reqcore_preview?sslmode=require",
      AUTH_SECRET: "synthetic-placeholder-secret-not-live",
      ALLOW_READ_ONLY_PREVIEW: "true",
      IMAGE_UPLOADS_ENABLED: "false",
      BILLING_PROVIDER: "disabled",
      LIVE_BILLING_ENABLED: "false",
      AUTH_DEV_LOGIN: "false",
    };

    const cfg = loadConfig(renderEnv);
    assert.equal(cfg.appUrl, "https://fixture-preview.onrender.com");
    assert.equal(cfg.authDevLogin, false);
    assert.equal(cfg.imageUploadsEnabled, false);
    assert.equal(cfg.allowReadOnlyPreview, true);
    assert.equal(cfg.liveBillingEnabled, false);

    const readiness = validateRuntimeReadiness(cfg, renderEnv);
    assert.equal(readiness.ready, true);
    assert.deepEqual(readiness.errors, []);
    assert.ok(readiness.warnings.some((w) => w.includes("read-only hosted preview")));
    assert.ok(readiness.warnings.some((w) => w.includes("IMAGE_UPLOADS_ENABLED=false")));

    const badLoopbackEnv = { ...renderEnv, APP_URL: "http://localhost:3000" };
    const badReadiness = validateRuntimeReadiness(loadConfig(badLoopbackEnv), badLoopbackEnv);
    assert.equal(badReadiness.ready, false);
    assert.ok(badReadiness.errors.some((e) => e.includes("loopback host on Render")));

    // Preview mode fails closed if IMAGE_UPLOADS_ENABLED=true or NODE_ENV !== "production"
    const uploadsEnabledPreview = { ...renderEnv, IMAGE_UPLOADS_ENABLED: "true" };
    assert.equal(validateRuntimeReadiness(loadConfig(uploadsEnabledPreview), uploadsEnabledPreview).ready, false);

    const nonProdPreview = { ...renderEnv, NODE_ENV: "development" };
    assert.equal(validateRuntimeReadiness(loadConfig(nonProdPreview), nonProdPreview).ready, false);

    // Rejects http:// or non-.onrender.com RENDER_EXTERNAL_URL under preview fallback
    assert.throws(
      () => loadConfig({ ...renderEnv, RENDER_EXTERNAL_URL: "http://fixture-preview.onrender.com" }),
      /https:\/\/\*\.onrender\.com/,
    );
    assert.throws(
      () => loadConfig({ ...renderEnv, RENDER_EXTERNAL_URL: "https://evil.example.net" }),
      /https:\/\/\*\.onrender\.com/,
    );

    // Normal production (ALLOW_READ_ONLY_PREVIEW=false) NEVER implicitly derives APP_URL from RENDER_EXTERNAL_URL
    const normalProdRenderEnv = {
      ...renderEnv,
      ALLOW_READ_ONLY_PREVIEW: "false",
      AUTH_GOOGLE_ID: "gid",
      AUTH_GOOGLE_SECRET: "gsec",
      AUTH_TRUST_HOST: "true",
    };
    const normalProdCfg = loadConfig(normalProdRenderEnv);
    assert.equal(normalProdCfg.appUrl, "http://localhost:3000");
    assert.equal(validateRuntimeReadiness(normalProdCfg, normalProdRenderEnv).ready, false);
  });

  it("refuses read-only preview if REQUIRE_AUTH_TO_BROWSE=true (prevents lockout)", () => {
    const lockoutEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "self-hosted",
      DATABASE_URL: "postgresql://placeholder:placeholder@127.0.0.1:5432/reqcore",
      AUTH_SECRET: "synthetic-placeholder-secret-not-live",
      ALLOW_READ_ONLY_PREVIEW: "true",
      IMAGE_UPLOADS_ENABLED: "false",
      REQUIRE_AUTH_TO_BROWSE: "true",
      BILLING_PROVIDER: "disabled",
    };
    const readiness = validateRuntimeReadiness(loadConfig(lockoutEnv), lockoutEnv);
    assert.equal(readiness.ready, false);
    assert.ok(readiness.errors.some((e) => e.includes("At least one SSO provider")));
  });

  it("fails closed for real billing AND live webhook in preview mode regardless of env mistakes", async () => {
    const misconfiguredPreviewEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "hosted",
      APP_URL: "https://fixture-preview.onrender.com",
      DATABASE_URL: "postgresql://placeholder:placeholder@dpg-example.render.com/reqcore_preview",
      AUTH_SECRET: "synthetic-placeholder-secret-not-live",
      ALLOW_READ_ONLY_PREVIEW: "true",
      IMAGE_UPLOADS_ENABLED: "false",
      BILLING_PROVIDER: "stripe",
      LIVE_BILLING_ENABLED: "true",
      STRIPE_SECRET_KEY: "synthetic_not_a_live_key_placeholder",
      STRIPE_WEBHOOK_SECRET: "synthetic_not_a_live_wh_placeholder",
      STRIPE_OFFICIAL_PRICE_ID: "price_synthetic_placeholder",
    };

    const cfg = loadConfig(misconfiguredPreviewEnv);
    assert.equal(cfg.liveBillingEnabled, false, "Preview must force liveBillingEnabled=false");

    const provider = createBillingProvider(cfg, misconfiguredPreviewEnv);
    assert.equal(
      provider.mode,
      "disabled",
      "Preview must force DisabledBillingProvider regardless of BILLING_PROVIDER=stripe",
    );
    await assert.rejects(() => provider.createOfficialSubscription("u1", "user@example.com"), /disabled/i);

    const readiness = validateRuntimeReadiness(cfg, misconfiguredPreviewEnv);
    assert.equal(readiness.ready, false);
    assert.ok(readiness.errors.some((e) => e.includes("ALLOW_READ_ONLY_PREVIEW=true")));

    // Even BILLING_PROVIDER=mock fails closed when ALLOW_READ_ONLY_PREVIEW=true
    const mockPreviewEnv = {
      ...misconfiguredPreviewEnv,
      BILLING_PROVIDER: "mock",
      LIVE_BILLING_ENABLED: "false",
    };
    const mockCfg = loadConfig(mockPreviewEnv);
    assert.equal(createBillingProvider(mockCfg, mockPreviewEnv).mode, "disabled");
    assert.equal(validateRuntimeReadiness(mockCfg, mockPreviewEnv).ready, false);

    // The disabled preview must reject the webhook before processing the request
    const webhookRes = await stripeWebhookPost(new Request("https://app.example.invalid/api/webhooks/stripe", { method: "POST" }));
    assert.equal(webhookRes.status, 503);
    assert.equal(webhookRes.headers.get("cache-control"), "private, no-store, max-age=0");
  });

  it("fails closed with 503 BEFORE reading request body when IMAGE_UPLOADS_ENABLED=false", async () => {
    const cfg = loadConfig({
      NODE_ENV: "production",
      IMAGE_UPLOADS_ENABLED: "false",
      ALLOW_READ_ONLY_PREVIEW: "true",
      BILLING_PROVIDER: "disabled",
    });

    const tmpDir = mkdtempSync(path.join(os.tmpdir(), "reqcore-preview-img-off-"));
    try {
      let bodyPulled = false;
      let authCalled = false;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            bodyPulled = true;
            controller.enqueue(new Uint8Array(64));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const req = new Request("https://fixture-preview.onrender.com/api/projects/demo/images", {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=----test" },
        body: stream,
        // @ts-expect-error Node fetch RequestInit supports duplex
        duplex: "half",
      });

      const res = await handlePostProjectImage(req, "demo", {
        config: cfg,
        getUser: async () => {
          authCalled = true;
          return null;
        },
        loadProject: async () => null,
        repo: {
          countByProject: async () => 0,
          createImage: async () => {
            throw new Error("should not create");
          },
        },
        store: createLocalFileImageStore(tmpDir),
      });

      assert.equal(res.status, 503);
      assert.equal(bodyPulled, false, "Upload stream must not be consumed when uploads are disabled");
      assert.equal(authCalled, false, "Should fail closed immediately before DB/auth lookup");
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("scopes anonymous session & /api/auth/* short-circuit strictly to zero-SSO read-only preview while keeping writes 401 and normal prod unchanged", async () => {
    const previewCfg = loadConfig({
      NODE_ENV: "production",
      ALLOW_READ_ONLY_PREVIEW: "true",
      IMAGE_UPLOADS_ENABLED: "false",
      BILLING_PROVIDER: "disabled",
    });
    assert.equal(shouldShortCircuitAnonymousSession(previewCfg), true);

    // Direct /api/auth/session & /api/auth/providers avoid UntrustedHost 500s; sign-in/other auth routes fail closed 503
    let fallbackCalled = false;
    const throwingFallback = () => {
      fallbackCalled = true;
      throw new Error("UntrustedHost");
    };

    const sessionRes = await dispatchAuthRouteRequest(
      new Request("https://fixture-preview.onrender.com/api/auth/session", { method: "GET" }),
      previewCfg,
      throwingFallback,
    );
    assert.equal(sessionRes.status, 200);
    assert.equal(await sessionRes.json(), null);
    assert.equal(sessionRes.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(fallbackCalled, false);

    const providersRes = await dispatchAuthRouteRequest(
      new Request("https://fixture-preview.onrender.com/api/auth/providers", { method: "GET" }),
      previewCfg,
      throwingFallback,
    );
    assert.equal(providersRes.status, 200);
    assert.deepEqual(await providersRes.json(), {});

    const signinPostRes = await dispatchAuthRouteRequest(
      new Request("https://fixture-preview.onrender.com/api/auth/signin", { method: "POST" }),
      previewCfg,
      throwingFallback,
    );
    assert.equal(signinPostRes.status, 503);
    assert.equal(fallbackCalled, false);

    // Anonymous (null) user still fails closed with 401 on write services
    const writeRes = await createProjectWithRequirements({
      user: null,
      rawBody: {
        title: "Unauthorized preview write",
        description: "Must fail closed with 401.",
        deliverable: "Rejected",
        visibility: "PUBLIC",
        requirements: [{ title: "Blocked", priority: "MUST_HAVE" }],
      },
      config: previewCfg,
      billing: createBillingProvider(previewCfg),
      repo: {
        createProject: async () => {
          throw new Error("should not create");
        },
        updateProjectStatus: async () => {
          throw new Error("should not update");
        },
        deleteProject: async () => undefined,
        createBounty: async () => {
          throw new Error("should not create bounty");
        },
      },
    });
    assert.equal(writeRes.ok, false);
    if (!writeRes.ok) assert.equal(writeRes.statusCode, 401);

    // Normal production (allowReadOnlyPreview=false) delegates unchanged to Auth.js fallback
    const normalProdNoSso = loadConfig({ NODE_ENV: "production", BILLING_PROVIDER: "disabled" });
    assert.equal(shouldShortCircuitAnonymousSession(normalProdNoSso), false);
    let delegatedNormal = false;
    const normalRes = await dispatchAuthRouteRequest(
      new Request("https://app.example.invalid/api/auth/session", { method: "GET" }),
      normalProdNoSso,
      () => {
        delegatedNormal = true;
        return Response.json({ delegated: true });
      },
    );
    assert.equal(delegatedNormal, true);
    assert.deepEqual(await normalRes.json(), { delegated: true });

    // Any configured SSO provider NEVER short-circuits (even if allowReadOnlyPreview=true)
    const previewWithGoogle = loadConfig({
      NODE_ENV: "production",
      ALLOW_READ_ONLY_PREVIEW: "true",
      BILLING_PROVIDER: "disabled",
      AUTH_GOOGLE_ID: "gid",
      AUTH_GOOGLE_SECRET: "gsec",
    });
    assert.equal(shouldShortCircuitAnonymousSession(previewWithGoogle), false);

    // Enabling SSO on Render without AUTH_URL or AUTH_TRUST_HOST fails readiness check (prevents UntrustedHost)
    const renderSsoEnv = {
      NODE_ENV: "production",
      RENDER: "true",
      RENDER_EXTERNAL_URL: "https://fixture-preview.onrender.com",
      DATABASE_URL: "postgresql://u:p@dpg-example.render.com/db",
      AUTH_SECRET: "synthetic-placeholder-secret",
      AUTH_GOOGLE_ID: "gid",
      AUTH_GOOGLE_SECRET: "gsec",
      BILLING_PROVIDER: "disabled",
    };
    const renderSsoReadiness = validateRuntimeReadiness(loadConfig(renderSsoEnv), renderSsoEnv);
    assert.equal(renderSsoReadiness.ready, false);
    assert.ok(renderSsoReadiness.errors.some((e) => e.includes("UntrustedHost")));
  });

  it("emits noindex metadata/headers only in preview mode and caches health DB probe briefly", async () => {
    assert.deepEqual(buildPreviewRobotsHeaders({ ALLOW_READ_ONLY_PREVIEW: "true" }), {
      "X-Robots-Tag": "noindex, nofollow, noarchive",
    });
    assert.deepEqual(buildPreviewRobotsHeaders({ ALLOW_READ_ONLY_PREVIEW: "false" }), {});

    const previewMeta = buildSiteMetadata({
      appName: "Requirements",
      platformMode: "hosted",
      allowReadOnlyPreview: true,
    });
    assert.deepEqual(previewMeta.robots, { index: false, follow: false });

    const normalMeta = buildSiteMetadata({
      appName: "Requirements",
      platformMode: "hosted",
      allowReadOnlyPreview: false,
    });
    assert.equal(normalMeta.robots, undefined);

    // Bounded 3s health DB probe cache coalesces bursts and refreshes after TTL
    let probeCalls = 0;
    let probeTime = 1000;
    const probe = createCachedHealthProbe(async () => {
      probeCalls += 1;
    }, 3000, () => probeTime);
    assert.equal(await probe.check(), "ok");
    probeTime = 2500;
    assert.equal(await probe.check(), "ok");
    assert.equal(probeCalls, 1);
    probeTime = 4500;
    assert.equal(await probe.check(), "ok");
    assert.equal(probeCalls, 2);
  });
});
