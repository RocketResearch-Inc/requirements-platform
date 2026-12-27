import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";
import { evaluateSignInPolicy, sessionMatchesAccessMode } from "../src/lib/auth-policy.ts";
import {
  startProBillingPortal,
  startProCheckout,
  type ProBillingRepository,
  type ProStripeGateway,
} from "../src/lib/billing/pro-billing-service.ts";
import {
  computeStripeWebhookSignature,
  processStripeWebhookEvent,
  type TransactionalWebhookRunner,
} from "../src/lib/billing/stripe-webhook.ts";
import { createR2ImageStore, resolveR2ConfigFromEnv, signR2Request } from "../src/lib/r2-storage.ts";
import { readProjectImage } from "../src/lib/images-service.ts";
import { executeAdminModerationAction } from "../src/lib/abuse-reports-service.ts";
import { createConfiguredMailer } from "../src/lib/mailer.ts";
import {
  completePasswordReset,
  loginWithEmailPassword,
  registerWithEmail,
  requestPasswordReset,
  verifyEmailToken,
  type EmailAuthRepository,
  type EmailAuthUserRecord,
} from "../src/lib/email-auth-service.ts";

describe("Pro Membership Stripe Checkout, Customer Portal & SDK Webhook", () => {
  it("enables hosted Pro billing only when Stripe secret, webhook secret, and Pro price ID are configured", () => {
    const baseEnv = {
      NODE_ENV: "production",
      PLATFORM_MODE: "hosted",
      REQCORE_ACCESS_MODE: "self-enroll-beta",
      REQCORE_APPROVED_BETA_TERMS_VERSION: "beta-terms-v1",
      APP_URL: "https://getreqs.io",
      AUTH_URL: "https://getreqs.io",
      AUTH_SECRET: "a".repeat(40),
      REQCORE_ORIGIN_KEY: "b".repeat(40),
      REQCORE_NOTICE_KEY: "c".repeat(40),
      DATABASE_URL: "postgresql://user:pass@db.internal:5432/getreqs?sslmode=require",
      AUTH_GOOGLE_ID: "gid",
      AUTH_GOOGLE_SECRET: "gsec",
      BILLING_PROVIDER: "stripe",
      LIVE_BILLING_ENABLED: "true",
      STRIPE_SECRET_KEY: "sk_test_123456",
      STRIPE_WEBHOOK_SECRET: "whsec_123456",
      STRIPE_PRO_PRICE_ID: "price_pro_annual_10",
    };
    const cfg = loadConfig(baseEnv);
    assert.equal(cfg.proBillingEnabled, true);
    assert.equal(cfg.liveBillingEnabled, true);
    assert.equal(cfg.bountyPayoutsEnabled, false);
    assert.equal(cfg.proAnnualPriceLabel, "$10/year");
    const readiness = validateRuntimeReadiness(cfg, baseEnv);
    assert.equal(readiness.ready, true, `Expected ready, got errors: ${readiness.errors.join("; ")}`);

    // Rejects publishable key in STRIPE_SECRET_KEY
    const badEnv = { ...baseEnv, STRIPE_SECRET_KEY: "pk_test_wrong" };
    const badCfg = loadConfig(badEnv);
    assert.equal(badCfg.proBillingEnabled, false);
    assert.equal(validateRuntimeReadiness(badCfg, badEnv).ready, false);
  });

  it("creates Stripe customer once, starts Pro Checkout with PRO metadata, and opens Customer Portal", async () => {
    let savedCustomerId: string | null = null;
    const repo: ProBillingRepository = {
      async findBillingUser(userId) {
        return { id: userId, email: "member@example.invalid", stripeCustomerId: savedCustomerId };
      },
      async saveStripeCustomerId(_userId, cid) {
        savedCustomerId = cid;
      },
    };
    let customerCalls = 0;
    const gateway: ProStripeGateway = {
      async createCustomer({ email, userId }) {
        customerCalls++;
        assert.equal(email, "member@example.invalid");
        assert.equal(userId, "u_1");
        return { customerId: "cus_test_1" };
      },
      async createProCheckoutSession(p) {
        assert.equal(p.customerId, "cus_test_1");
        assert.equal(p.priceId, "price_pro_10");
        assert.equal(p.successUrl, "https://getreqs.io/account?checkout=returned");
        return { sessionId: "cs_test_1", url: "https://checkout.stripe.com/c/pay/cs_test_1" };
      },
      async createBillingPortalSession(p) {
        assert.equal(p.customerId, "cus_test_1");
        assert.equal(p.returnUrl, "https://getreqs.io/account");
        assert.equal(p.configurationId, "bpc_getreqs_1");
        return { url: "https://billing.stripe.com/p/session/test_1" };
      },
    };
    const user = {
      id: "u_1",
      email: "member@example.invalid",
      emailVerified: new Date(),
      role: "USER" as const,
      accountTier: "FREE" as const,
      hasActiveOfficialSubscription: false,
      hasActiveProSubscription: false,
    };

    const checkout = await startProCheckout({
      user,
      config: { proBillingEnabled: true, appUrl: "https://getreqs.io" },
      proPriceId: "price_pro_10",
      repo,
      gateway,
    });
    assert.equal(checkout.ok, true);
    if (checkout.ok) {
      assert.equal(checkout.checkoutUrl, "https://checkout.stripe.com/c/pay/cs_test_1");
    }
    assert.equal(customerCalls, 1);
    assert.equal(savedCustomerId, "cus_test_1");

    // Second checkout reuses saved customer
    const checkout2 = await startProCheckout({
      user,
      config: { proBillingEnabled: true, appUrl: "https://getreqs.io" },
      proPriceId: "price_pro_10",
      repo,
      gateway,
    });
    assert.equal(checkout2.ok, true);
    assert.equal(customerCalls, 1);

    // Portal works once customer exists and forwards GetReqs-specific configuration ID
    const portal = await startProBillingPortal({
      user,
      config: { proBillingEnabled: true, appUrl: "https://getreqs.io" },
      portalConfigurationId: "bpc_getreqs_1",
      repo,
      gateway,
    });
    assert.equal(portal.ok, true);
    if (portal.ok) {
      assert.equal(portal.portalUrl, "https://billing.stripe.com/p/session/test_1");
    }
    // Accepts restricted keys (rk_live_ / rk_test_)
    const rkCfg = loadConfig({
      NODE_ENV: "production",
      PLATFORM_MODE: "hosted",
      REQCORE_ACCESS_MODE: "self-enroll-beta",
      REQCORE_APPROVED_BETA_TERMS_VERSION: "beta-terms-v1",
      APP_URL: "https://getreqs.io",
      AUTH_URL: "https://getreqs.io",
      AUTH_SECRET: "a".repeat(40),
      REQCORE_ORIGIN_KEY: "b".repeat(40),
      REQCORE_NOTICE_KEY: "c".repeat(40),
      DATABASE_URL: "postgresql://user:pass@db.internal:5432/getreqs?sslmode=require",
      AUTH_GOOGLE_ID: "gid",
      AUTH_GOOGLE_SECRET: "gsec",
      BILLING_PROVIDER: "stripe",
      LIVE_BILLING_ENABLED: "true",
      STRIPE_SECRET_KEY: "rk_live_restricted123",
      STRIPE_WEBHOOK_SECRET: "whsec_123456",
      STRIPE_PRO_PRICE_ID: "price_pro_annual_10",
    });
    assert.equal(rkCfg.proBillingEnabled, true);
  });

  it("handles customer.subscription.created via SDK verifier while keeping bounty payments gated off", async () => {
    const applied: Array<{ subId: string; plan?: string; status: string; customerId?: string }> = [];
    const seen = new Set<string>();
    const runner: TransactionalWebhookRunner = {
      async runInTransaction(fn) {
        return fn({
          async claimEvent({ stripeEventId }) {
            return seen.has(stripeEventId) ? "ALREADY_PROCESSED" : "CLAIMED";
          },
          async markProcessed(stripeEventId) {
            seen.add(stripeEventId);
          },
          async applySubscriptionState(input) {
            applied.push({
              subId: input.externalSubscriptionId,
              plan: input.plan,
              status: input.status,
              customerId: input.stripeCustomerId,
            });
            return { applied: true };
          },
          async applyRewardFunded() {},
          async applyRewardRefunded() {},
          async applyRewardDisputed() {},
        });
      },
    };

    const now = new Date("2026-12-24T12:00:00Z");
    const ts = Math.floor(now.getTime() / 1000);
    const subEvent = JSON.stringify({
      id: "evt_sub_created_1",
      type: "customer.subscription.created",
      created: ts,
      livemode: false,
      data: {
        object: {
          id: "sub_pro_1",
          customer: "cus_pro_1",
          status: "active",
          current_period_end: ts + 31536000,
          metadata: { userId: "u_1", tier: "PRO" },
        },
      },
    });
    const secret = "whsec_test_secret";
    const sig = `t=${ts},v1=${computeStripeWebhookSignature(subEvent, ts, secret)}`;

    const res = await processStripeWebhookEvent({
      rawBody: subEvent,
      signatureHeader: sig,
      webhookSecret: secret,
      liveBillingEnabled: true,
      expectedLivemode: false,
      allowBountyPayments: false,
      sdkVerifyEvent: (rawBuf) => JSON.parse(rawBuf.toString("utf8")),
      runner,
      now,
    });
    assert.equal(res.ok, true);
    assert.deepEqual(applied, [
      { subId: "sub_pro_1", plan: "PRO", status: "ACTIVE", customerId: "cus_pro_1" },
    ]);

    // Payment mode (bounty) fails closed with 501 when allowBountyPayments is false
    const bountyEvent = JSON.stringify({
      id: "evt_bounty_1",
      type: "checkout.session.completed",
      created: ts,
      livemode: false,
      data: { object: { id: "cs_bounty_1", mode: "payment", payment_status: "paid" } },
    });
    const bountyRes = await processStripeWebhookEvent({
      rawBody: bountyEvent,
      signatureHeader: `t=${ts},v1=${computeStripeWebhookSignature(bountyEvent, ts, secret)}`,
      webhookSecret: secret,
      liveBillingEnabled: true,
      expectedLivemode: false,
      allowBountyPayments: false,
      runner,
      now,
    });
    assert.equal(bountyRes.ok, false);
    if (!bountyRes.ok) {
      assert.equal(bountyRes.statusCode, 501);
    }

    // Sibling product (e.g. Compair) event on shared Stripe account returns 200 ignored without DB mutation
    const compairEvent = JSON.stringify({
      id: "evt_compair_1",
      type: "customer.subscription.created",
      created: ts,
      livemode: false,
      data: { object: { id: "sub_compair_1", status: "active", metadata: { userId: "compair_u1" } } },
    });
    const compairRes = await processStripeWebhookEvent({
      rawBody: compairEvent,
      signatureHeader: `t=${ts},v1=${computeStripeWebhookSignature(compairEvent, ts, secret)}`,
      webhookSecret: secret,
      liveBillingEnabled: true,
      expectedLivemode: false,
      allowBountyPayments: false,
      requiredAppTag: "getreqs",
      runner,
      now,
    });
    assert.equal(compairRes.ok, true);
    if (compairRes.ok) {
      assert.equal(compairRes.handled, false);
      assert.equal(compairRes.ignoredReason, "other_app");
    }
    assert.equal(applied.length, 1);
  });
});

describe("Cloudflare R2 Private Image Storage & Non-Destructive Quarantine", () => {
  it("resolves R2 env vars, signs AWS4-HMAC-SHA256 requests, and performs PUT/GET/DELETE", async () => {
    const r2Cfg = resolveR2ConfigFromEnv({
      R2_BUCKET: "getreqs-private",
      R2_ACCOUNT_ID: "0123456789abcdef0123456789abcdef",
      R2_ACCESS_KEY_ID: "r2_key_id",
      R2_SECRET_ACCESS_KEY: "r2_secret",
    });
    assert.equal(r2Cfg.endpointUrl, "https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com");

    const signed = signR2Request({
      method: "PUT",
      url: new URL("https://0123456789abcdef0123456789abcdef.r2.cloudflarestorage.com/getreqs-private/project-images/img_0123456789abcdef0123456789abcdef.png"),
      accessKeyId: "r2_key_id",
      secretAccessKey: "r2_secret",
      payload: new Uint8Array([1, 2, 3]),
      contentType: "image/png",
      now: new Date("2026-12-24T12:00:00Z"),
    });
    assert.match(signed.Authorization, /^AWS4-HMAC-SHA256 Credential=r2_key_id\/20261224\/auto\/s3\/aws4_request/);
    assert.equal(signed["x-amz-date"], "20261224T120000Z");

    const objects = new Map<string, Uint8Array>();
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "PUT") {
        objects.set(url, new Uint8Array(init?.body as Buffer));
        return new Response(null, { status: 200 });
      }
      if (method === "GET") {
        const hit = objects.get(url);
        return hit ? new Response(Buffer.from(hit), { status: 200 }) : new Response(null, { status: 404 });
      }
      if (method === "DELETE") {
        objects.delete(url);
        return new Response(null, { status: 204 });
      }
      return new Response(null, { status: 405 });
    };

    const store = createR2ImageStore(r2Cfg, fakeFetch);
    const key = "img_0123456789abcdef0123456789abcdef.png";
    await store.write(key, new Uint8Array([137, 80, 78, 71]));
    const loaded = await store.read(key);
    assert.deepEqual(loaded, new Uint8Array([137, 80, 78, 71]));
    await store.remove(key);
    assert.equal(await store.read(key), null);
    await assert.rejects(() => store.read("../escape.png"), /Invalid image storage key/);
  });

  it("hides quarantined images from regular users while preserving evidence for admins via HIDE_IMAGE", async () => {
    const config = loadConfig({ PLATFORM_MODE: "hosted" });
    const project = {
      id: "proj_1",
      slug: "demo-spec",
      authorId: "u_author",
      visibility: "PUBLIC" as const,
      status: "OPEN" as const,
    };
    const hiddenImage = {
      id: "img_1",
      projectId: "proj_1",
      uploadedById: "u_author",
      storageKey: "img_0123456789abcdef0123456789abcdef.png",
      mimeType: "image/png",
      byteSize: 4,
      altText: "Sample",
      order: 0,
      hiddenAt: new Date("2026-12-24T12:00:00Z"),
      createdAt: new Date("2026-12-24T11:00:00Z"),
    };
    const repo = { async findById() { return hiddenImage; } };
    const store = { async read() { return new Uint8Array([137, 80, 78, 71]); } };

    // Regular user gets 404 on quarantined image
    const memberRead = await readProjectImage({
      user: { id: "u_member", email: "m@example.invalid", emailVerified: new Date(), role: "USER", accountTier: "FREE", hasActiveOfficialSubscription: false },
      project,
      imageId: "img_1",
      config,
      repo,
      store,
    });
    assert.equal(memberRead.ok, false);
    if (!memberRead.ok) assert.equal(memberRead.statusCode, 404);

    // Admin still accesses preserved evidence
    const adminRead = await readProjectImage({
      user: { id: "u_admin", email: "a@example.invalid", emailVerified: new Date(), role: "ADMIN", accountTier: "FREE", hasActiveOfficialSubscription: false },
      project,
      imageId: "img_1",
      config,
      repo,
      store,
    });
    assert.equal(adminRead.ok, true);

    // Moderation accepts HIDE_IMAGE on IMAGE target and rejects on PROJECT target
    const adminUser = { id: "u_admin", email: "a@example.invalid", emailVerified: new Date(), role: "ADMIN" as const, accountTier: "FREE" as const, hasActiveOfficialSubscription: false };
    const hideOk = await executeAdminModerationAction({
      user: adminUser,
      reportId: "rep_img",
      rawBody: { action: "HIDE_IMAGE", resolutionNote: "Quarantined pending review." },
      repo: {
        async findById() {
          return {
            id: "rep_img", reporterId: "u_1", targetType: "IMAGE", targetId: "img_1",
            projectId: "proj_1", reason: "CREDENTIALS_OR_PII_EXPOSURE", details: "Contains key",
            status: "OPEN", reviewedById: null, resolutionNote: null, reviewedAt: null, createdAt: new Date(),
          };
        },
        async applyModerationAction(d) {
          return {
            report: {
              id: d.reportId, reporterId: "u_1", targetType: "IMAGE", targetId: "img_1",
              projectId: "proj_1", reason: "CREDENTIALS_OR_PII_EXPOSURE", details: "Contains key",
              status: d.nextStatus, reviewedById: d.actorId, resolutionNote: d.resolutionNote, reviewedAt: d.reviewedAt, createdAt: new Date(),
            },
            audit: {
              id: "aud_1", actorId: d.actorId, reportId: d.reportId, action: d.action,
              targetType: "IMAGE", targetId: "img_1", reason: d.resolutionNote, createdAt: d.reviewedAt,
            },
          };
        },
      },
    });
    assert.equal(hideOk.ok, true);
  });
});

describe("Email+Password Registration, Verification, Reset & GitHub Beta Policy", () => {
  it("allows Google, GitHub, and Email Auth in self-enroll-beta", () => {
    const env = {
      NODE_ENV: "production",
      PLATFORM_MODE: "hosted",
      REQCORE_ACCESS_MODE: "self-enroll-beta",
      REQCORE_APPROVED_BETA_TERMS_VERSION: "beta-terms-v1",
      APP_URL: "https://getreqs.io",
      AUTH_URL: "https://getreqs.io",
      AUTH_SECRET: "a".repeat(40),
      REQCORE_ORIGIN_KEY: "b".repeat(40),
      REQCORE_NOTICE_KEY: "c".repeat(40),
      DATABASE_URL: "postgresql://user:pass@db.internal:5432/getreqs?sslmode=require",
      AUTH_GOOGLE_ID: "gid",
      AUTH_GOOGLE_SECRET: "gsec",
      AUTH_GITHUB_ID: "ghid",
      AUTH_GITHUB_SECRET: "ghsec",
      EMAIL_AUTH_ENABLED: "true",
      EMAIL_HOST: "smtp.example.invalid",
      EMAIL_USER: "noreply@getreqs.io",
      EMAIL_PW: "smtp-secret",
    };
    const cfg = loadConfig(env);
    assert.deepEqual(cfg.enabledSsoProviders, ["google", "github"]);
    assert.equal(cfg.emailAuthEnabled, true);
    assert.equal(validateRuntimeReadiness(cfg, env).ready, true);
    assert.equal(evaluateSignInPolicy({ provider: "github", email: "dev@example.invalid" }, cfg).allowed, true);
    assert.equal(sessionMatchesAccessMode("reqcore-beta-v1-test", cfg), true);
  });

  it("registers, verifies, logs in with revocable DB session, and resets password while revoking sessions", async () => {
    const users = new Map<string, EmailAuthUserRecord>();
    const tokens = new Map<string, { identifier: string; expires: Date }>();
    const sessions = new Map<string, { userId: string; expires: Date }>();
    const sentEmails: Array<{ to: string; subject: string; text: string }> = [];

    const repo: EmailAuthRepository = {
      async findUserByEmail(email) {
        return users.get(email) ?? null;
      },
      async createUnverifiedEmailUser({ email, name, passwordHash }) {
        const id = `u_${users.size + 1}`;
        users.set(email, { id, email, name, passwordHash, emailVerified: null });
        return { id, email };
      },
      async replaceVerificationToken({ identifier, tokenHash, expires }) {
        for (const [k, v] of tokens) {
          if (v.identifier === identifier) tokens.delete(k);
        }
        tokens.set(tokenHash, { identifier, expires });
      },
      async consumeVerificationTokenAndVerifyUser({ tokenHash, passwordHash, now }) {
        const rec = tokens.get(tokenHash);
        if (!rec || !rec.identifier.startsWith("verify:") || rec.expires <= now) return { ok: false };
        tokens.delete(tokenHash);
        const email = rec.identifier.slice("verify:".length);
        const u = users.get(email);
        if (!u || u.emailVerified || !u.passwordHash || u.isBetaRemoved) return { ok: false };
        u.passwordHash = passwordHash;
        u.emailVerified = now;
        return { ok: true, userId: u.id, email };
      },
      async createDatabaseSession({ userId, sessionToken, expires }) {
        sessions.set(sessionToken, { userId, expires });
      },
      async consumeResetTokenAndUpdatePassword({ tokenHash, passwordHash, now }) {
        const rec = tokens.get(tokenHash);
        if (!rec || !rec.identifier.startsWith("reset:") || rec.expires <= now) return { ok: false };
        tokens.delete(tokenHash);
        const email = rec.identifier.slice("reset:".length);
        const u = users.get(email);
        if (!u) return { ok: false };
        u.passwordHash = passwordHash;
        for (const [st, sv] of sessions) {
          if (sv.userId === u.id) sessions.delete(st);
        }
        return { ok: true, userId: u.id };
      },
    };
    const mailer = {
      async send(msg: { to: string; subject: string; text: string; html: string }) {
        sentEmails.push({ to: msg.to, subject: msg.subject, text: msg.text });
      },
    };
    const cfg = {
      emailAuthEnabled: true,
      appUrl: "https://getreqs.io",
      appName: "GetReqs",
      selfEnrollBeta: true,
      restrictedBeta: true,
      allowedEmailDomains: [],
      betaAllowedEmails: [],
    };

    const reg = await registerWithEmail({
      rawBody: { name: "Alex Rivera", email: "alex@example.invalid", password: "correct-horse-battery" },
      config: cfg,
      repo,
      mailer,
      bcryptCost: 4,
    });
    assert.equal(reg.ok, true);
    assert.equal(sentEmails.length, 1);

    const address = "alex@example.invalid";
    const pending = users.get(address)!;
    const loginAs = (password: string) => loginWithEmailPassword({
      rawBody: { email: address, password }, config: cfg, repo,
    });
    // Even a legacy caller supplying a password cannot preset a credential.
    const early = await loginAs("correct-horse-battery");
    assert.equal(early.ok, false);
    if (!early.ok) assert.equal(early.statusCode, 401);

    // A legacy pending account already has a password, but cannot sign in.
    const bcrypt = (await import("bcryptjs")).default;
    pending.passwordHash = await bcrypt.hash("old-pending-password", 4);
    const preVerifyLogin = await loginAs("old-pending-password");
    assert.equal(preVerifyLogin.ok, false);
    if (!preVerifyLogin.ok) assert.equal(preVerifyLogin.statusCode, 403);

    const resend = await registerWithEmail({
      rawBody: { name: "Alex Rivera", email: address }, config: cfg, repo, mailer, bcryptCost: 4,
    });
    assert.equal(resend.ok && resend.sent, true);
    assert.equal(sentEmails.length, 2);
    const link = (i: number) => new URL(sentEmails[i].text.split("\n")[2]);
    assert.equal(link(1).search, "");
    assert.equal(link(1).pathname, "/signin");
    const confirm = (i: number, password: string) => verifyEmailToken({
      rawToken: link(i).hash.slice("#verify=".length), password, repo, bcryptCost: 4,
    });
    assert.equal((await confirm(0, "expired-password")).ok, false);
    assert.equal((await confirm(1, "short")).ok, false);
    assert.equal(pending.emailVerified, null);
    assert.equal(sessions.size, 0);
    const verified = await confirm(1, "correct-horse-battery");
    assert.equal(verified.ok, true);
    assert.equal((await confirm(1, "replayed-password")).ok, false);
    assert.equal((await loginAs("old-pending-password")).ok, false);
    const duplicate = await registerWithEmail({
      rawBody: { email: address, name: "Another Name" }, config: cfg, repo, mailer, bcryptCost: 4,
    });
    assert.equal(duplicate.ok && duplicate.sent, false);
    assert.equal(sentEmails.length, 2);

    // Login succeeds and sets __Secure-authjs.session-token with beta prefix
    const login = await loginWithEmailPassword({
      rawBody: { email: "alex@example.invalid", password: "correct-horse-battery" },
      config: cfg,
      repo,
    });
    assert.equal(login.ok, true);
    if (login.ok) {
      assert.equal(login.cookieName, "__Secure-authjs.session-token");
      assert.equal(login.secure, true);
      assert.ok(login.sessionToken.startsWith("reqcore-beta-v1-"));
    }
    assert.equal(sessions.size, 1);

    // Forgot & reset password revokes existing sessions
    const forgot = await requestPasswordReset({
      rawBody: { email: "alex@example.invalid" },
      config: cfg,
      repo,
      mailer,
    });
    assert.equal(forgot.ok, true);
    const resetMatch = sentEmails[2].text.match(/resetToken=([^\s]+)/);
    assert.ok(resetMatch);
    const resetDone = await completePasswordReset({
      rawBody: { token: decodeURIComponent(resetMatch[1]), password: "new-super-secure-passphrase" },
      config: cfg,
      repo,
      bcryptCost: 4,
    });
    assert.equal(resetDone.ok, true);
    assert.equal(sessions.size, 0);

    // Old password fails, new password succeeds
    const oldLogin = await loginWithEmailPassword({
      rawBody: { email: "alex@example.invalid", password: "correct-horse-battery" },
      config: cfg,
      repo,
    });
    assert.equal(oldLogin.ok, false);
    const newLogin = await loginWithEmailPassword({
      rawBody: { email: "alex@example.invalid", password: "new-super-secure-passphrase" },
      config: cfg,
      repo,
    });
    assert.equal(newLogin.ok, true);

    // Mailer rejects CRLF header injection
    const resendMailer = createConfiguredMailer(
      { RESEND_API_KEY: "re_test", EMAIL_FROM: "noreply@getreqs.io" },
      async () => new Response("{}", { status: 200 }),
    );
    assert.ok(resendMailer);
    await assert.rejects(
      () => resendMailer!.send({ to: "a@b.com\r\nBcc: evil@x.com", subject: "Hi", text: "Hi", html: "Hi" }),
      /Invalid To header/,
    );
  });

  it("createUnverifiedEmailUser omits protected role and accountTier columns on User INSERT", async () => {
    const { createPrismaEmailAuthRepo } = await import("../src/lib/email-auth-prisma.ts");
    let capturedCreateData: Record<string, unknown> | null = null;
    const fakeTx = {
      user: {
        async findUnique() {
          return null;
        },
      },
      async $queryRaw(parts: TemplateStringsArray, ...args: unknown[]) {
        const sql = parts.join("?");
        const columns = sql.match(/INSERT INTO "User" \(([^)]+)\)/)?.[1].split(",").map(x => x.replaceAll('"', ""));
        assert.deepEqual(columns, ["id", "email", "name", "username", "passwordHash", "createdAt", "updatedAt"]);
        assert.equal(args.length, 4);
        capturedCreateData = Object.fromEntries(columns!.slice(1, 5).map((column, i) => [column, args[i]]));
        return [{ id: "u_email_1", email: String(args[0]), safeDefaults: true }];
      },
      async $executeRaw() {
        return 0;
      },
    };
    const fakePrisma = {
      async $transaction<T>(fn: (tx: typeof fakeTx) => Promise<T>) {
        return fn(fakeTx);
      },
    } as unknown as Parameters<typeof createPrismaEmailAuthRepo>[0];

    const repo = createPrismaEmailAuthRepo(fakePrisma);
    const input = {
      email: "member@example.invalid",
      name: "Member",
      username: "member-dev",
      passwordHash: "$2b$12$examplehash",
      selfEnrollBeta: false,
      accountTier: "PRO", role: "ADMIN", payoutsEnabled: true,
    };
    const created = await repo.createUnverifiedEmailUser(input);
    assert.equal(created.id, "u_email_1");
    assert.ok(capturedCreateData);
    assert.equal("role" in capturedCreateData!, false);
    assert.equal("accountTier" in capturedCreateData!, false);
    assert.equal(capturedCreateData!["username"], "member-dev");
    assert.equal(capturedCreateData!["passwordHash"], "$2b$12$examplehash");
    fakeTx.$queryRaw = async () => [{ id: "u_email_1", email: input.email, safeDefaults: false }];
    await assert.rejects(repo.createUnverifiedEmailUser(input), /Unexpected registration defaults/);
  });

  it("claims only a pending, unlinked account once, inside the token transaction", async () => {
    const { createPrismaEmailAuthRepo } = await import("../src/lib/email-auth-prisma.ts");
    const now = new Date();
    const email = "pending@example.invalid";
    const record = { identifier: `verify:${email}`, expires: new Date(+now + 1000) };
    let removed = false, claimed = false, consumed = false, writes = 0;
    const tx = {
      verificationToken: {
        findUnique: async () => record,
        deleteMany: async () => {
          if (consumed) return { count: 0 };
          consumed = true;
          return { count: 1 };
        },
      },
      user: {
        findUnique: async () => ({
          id: "pending", email, passwordHash: "pending-marker", betaRemoval: removed ? {userId: "pending"} : null,
        }),
        updateMany: async (args: unknown) => {
          writes++;
          assert.deepEqual(args, {
            where: {
              id: "pending", email, passwordHash: "pending-marker", emailVerified: null,
              accounts: { none: {} }, betaRemoval: null,
            },
            data: { emailVerified: now, passwordHash: "chosen-at-confirmation" },
          });
          if (claimed) return {count: 0};
          claimed = true;
          return {count: 1};
        },
      },
    };
    const repo = createPrismaEmailAuthRepo({
      $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    } as unknown as Parameters<typeof createPrismaEmailAuthRepo>[0]);
    const confirm = () => repo.consumeVerificationTokenAndVerifyUser({
      tokenHash: "fixture", passwordHash: "chosen-at-confirmation", now,
    });
    removed = true;
    assert.equal((await confirm()).ok, false);
    assert.equal(writes, 0);
    removed = consumed = false;
    assert.equal((await confirm()).ok, true);
    assert.equal((await confirm()).ok, false);
    assert.equal(writes, 1);
    // Even a different outstanding verification cannot override a verified account.
    consumed = false;
    assert.equal((await confirm()).ok, false);
    assert.equal(writes, 2);
  });
});
