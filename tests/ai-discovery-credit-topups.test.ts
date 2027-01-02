import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  reserveDiscoveryAllowance,
  type DiscoveryBonusCreditRepository,
} from "../src/lib/ai/discovery-credits.ts";
import {
  startDiscoveryTopupCheckout,
  type ProBillingRepository,
  type ProStripeGateway,
} from "../src/lib/billing/pro-billing-service.ts";
import {
  processStripeWebhookEvent,
  type DiscoveryTopupDisputeInput,
  type DiscoveryTopupGrantedInput,
  type DiscoveryTopupRefundInput,
  type StripeWebhookTransactionContext,
  type TransactionalWebhookRunner,
} from "../src/lib/billing/stripe-webhook.ts";
import {
  canBuyDiscoveryCredits,
  loadDiscoveryTopupConfig,
  validateTopupDollarAmount,
} from "../src/lib/billing/topup-config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import type { MonthlyQuotaOutcome } from "../src/lib/write-rate-limit.ts";

function signStripe(rawBody: string, secret: string, ts = 1_767_225_600): string {
  const sig = createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex");
  return `t=${ts},v1=${sig}`;
}

function makeProUser(overrides: Partial<EntitlementUser> = {}): EntitlementUser {
  return {
    id: "user_pro_1",
    email: "pro@example.org",
    emailVerified: new Date("2026-12-01T00:00:00Z"),
    role: "USER",
    accountTier: "PRO",
    hasActiveProSubscription: true,
    hasActiveOfficialSubscription: false,
    ...overrides,
  };
}

test("topup-config defaults to 10 credits/$1, $5 min, $100 max, keeps sales default-OFF until AI_DISCOVERY_TOPUP_SALES_ENABLED=true, and keeps fulfillment active", () => {
  const off = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
  });
  assert.equal(off.enabled, false);
  assert.equal(off.salesEnabled, false);
  assert.equal(off.fulfillmentEnabled, false);
  assert.equal(off.unitPriceId, null);
  assert.equal(off.creditsPerDollar, 10);
  assert.equal(off.minDollars, 5);
  assert.equal(off.maxDollars, 100);

  const badPrice = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
    STRIPE_TOPUP_UNIT_PRICE_ID: "prod_not_a_price",
    AI_DISCOVERY_TOPUP_SALES_ENABLED: "true",
  });
  assert.equal(badPrice.enabled, false);
  assert.equal(badPrice.salesEnabled, false);
  assert.equal(badPrice.fulfillmentEnabled, false);

  // Price configured without sales flag -> sales paused (default OFF), server fulfillment still ON!
  const pausedSales = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
    STRIPE_TOPUP_UNIT_PRICE_ID: "price_topup_unit_1usd",
  });
  assert.equal(pausedSales.enabled, false);
  assert.equal(pausedSales.salesEnabled, false);
  assert.equal(pausedSales.fulfillmentEnabled, true);
  assert.equal(pausedSales.unitPriceId, "price_topup_unit_1usd");

  const on = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
    STRIPE_TOPUP_UNIT_PRICE_ID: "price_topup_unit_1usd",
    AI_DISCOVERY_TOPUP_SALES_ENABLED: "true",
    AI_DISCOVERY_TOPUP_CREDITS_PER_DOLLAR: "10",
    AI_DISCOVERY_TOPUP_MIN_DOLLARS: "5",
    AI_DISCOVERY_TOPUP_MAX_DOLLARS: "75",
  });
  assert.equal(on.enabled, true);
  assert.equal(on.salesEnabled, true);
  assert.equal(on.fulfillmentEnabled, true);
  assert.equal(on.unitPriceId, "price_topup_unit_1usd");
  assert.equal(on.maxDollars, 75);

  assert.deepEqual(validateTopupDollarAmount(5, on), { ok: true, dollars: 5, amountCents: 500, credits: 50 });
  assert.deepEqual(validateTopupDollarAmount("12", on), { ok: true, dollars: 12, amountCents: 1200, credits: 120 });
  assert.equal(validateTopupDollarAmount(4, on).ok, false);
  assert.equal(validateTopupDollarAmount(5.5, on).ok, false);
  assert.equal(validateTopupDollarAmount(76, on).ok, false);
  assert.equal(validateTopupDollarAmount("abc", on).ok, false);
});

test("startDiscoveryTopupCheckout enforces sales flag, Pro membership, $5 minimum, whole dollars, and safe returnPath", async () => {
  const pausedConfig = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
    STRIPE_TOPUP_UNIT_PRICE_ID: "price_unit_1usd",
    AI_DISCOVERY_TOPUP_SALES_ENABLED: "false",
  });
  const topupConfig = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
    STRIPE_TOPUP_UNIT_PRICE_ID: "price_unit_1usd",
    AI_DISCOVERY_TOPUP_SALES_ENABLED: "true",
  });
  const config = { proBillingEnabled: true, appUrl: "https://getreqs.io" };
  const capturedCheckouts: Array<Record<string, unknown>> = [];

  const repo: ProBillingRepository = {
    async findBillingUser(userId) {
      return { id: userId, email: "pro@example.org", stripeCustomerId: "cus_bound_1" };
    },
    async saveStripeCustomerId(_userId, cid) {
      return cid;
    },
  };
  const gateway: ProStripeGateway = {
    async createCustomer() {
      return { customerId: "cus_new" };
    },
    async createProCheckoutSession() {
      return { sessionId: "cs_pro", url: "https://checkout.stripe.com/pro" };
    },
    async createTopupCheckoutSession(params) {
      capturedCheckouts.push(params as unknown as Record<string, unknown>);
      return { sessionId: "cs_topup_1", url: "https://checkout.stripe.com/topup" };
    },
    async createBillingPortalSession() {
      return { url: "https://billing.stripe.com/portal" };
    },
  };

  // Sales paused (default-off flag) blocks new Checkout sessions with 503 even when STRIPE_TOPUP_UNIT_PRICE_ID is set
  const pausedBlocked = await startDiscoveryTopupCheckout({
    user: makeProUser(),
    dollars: 5,
    config,
    topupConfig: pausedConfig,
    repo,
    gateway,
  });
  assert.equal(pausedBlocked.ok, false);
  if (!pausedBlocked.ok) assert.equal(pausedBlocked.statusCode, 503);
  assert.equal(capturedCheckouts.length, 0);

  // Free user blocked with 403
  const freeBlocked = await startDiscoveryTopupCheckout({
    user: makeProUser({ accountTier: "FREE", hasActiveProSubscription: false }),
    dollars: 10,
    config,
    topupConfig,
    repo,
    gateway,
  });
  assert.equal(freeBlocked.ok, false);
  if (!freeBlocked.ok) assert.equal(freeBlocked.statusCode, 403);

  // Under $5 minimum blocked with 400
  const underMin = await startDiscoveryTopupCheckout({
    user: makeProUser(),
    dollars: 4,
    config,
    topupConfig,
    repo,
    gateway,
  });
  assert.equal(underMin.ok, false);
  if (!underMin.ok) assert.equal(underMin.statusCode, 400);

  // Valid $15 top-up with unsafe returnPath falls back to /account
  const ok = await startDiscoveryTopupCheckout({
    user: makeProUser(),
    dollars: 15,
    returnPath: "https://evil.example/steal",
    config,
    topupConfig,
    repo,
    gateway,
  });
  assert.equal(ok.ok, true);
  if (!ok.ok) return;
  assert.equal(ok.dollars, 15);
  assert.equal(ok.credits, 150);
  const firstCheckout = capturedCheckouts[0];
  assert.equal(firstCheckout?.unitPriceId, "price_unit_1usd");
  assert.equal(firstCheckout?.dollars, 15);
  assert.equal(firstCheckout?.minDollars, 5);
  assert.equal(firstCheckout?.maxDollars, 100);
  assert.equal(firstCheckout?.successUrl, "https://getreqs.io/account?topup=returned");

  // Valid /spec-builder returnPath preserved
  const specReturn = await startDiscoveryTopupCheckout({
    user: makeProUser(),
    dollars: 7,
    returnPath: "/spec-builder",
    config,
    topupConfig,
    repo,
    gateway,
  });
  assert.equal(specReturn.ok, true);
  assert.equal(capturedCheckouts[1]?.successUrl, "https://getreqs.io/spec-builder?topup=returned");
});

test("Stripe webhook grants variable top-up credits idempotently, rejects wrong unit price/amount, and revokes on refund or dispute", async () => {
  const secret = "whsec_topup_test_secret";
  const now = new Date(1_767_225_600 * 1000);
  const processed = new Set<string>();
  const purchases = new Map<
    string,
    {
      sessionId: string;
      paymentIntentId: string;
      userId: string;
      amountCents: number;
      creditsGranted: number;
      creditsRevoked: number;
      status: string;
    }
  >();
  let bonusBalance = 0;

  const runner: TransactionalWebhookRunner = {
    async runInTransaction(fn) {
      const tx: StripeWebhookTransactionContext = {
        async claimEvent({ stripeEventId }) {
          return processed.has(stripeEventId) ? "ALREADY_PROCESSED" : "CLAIMED";
        },
        async markProcessed(stripeEventId) {
          processed.add(stripeEventId);
        },
        async applySubscriptionState() {
          return { applied: true };
        },
        async applyRewardFunded() {},
        async applyRewardRefunded() {},
        async applyRewardDisputed() {},
        async applyDiscoveryTopupGranted(input: DiscoveryTopupGrantedInput) {
          if (purchases.has(input.checkoutSessionId)) return { applied: false };
          purchases.set(input.checkoutSessionId, {
            sessionId: input.checkoutSessionId,
            paymentIntentId: input.externalPaymentIntentId,
            userId: input.userId,
            amountCents: input.amountCents,
            creditsGranted: input.creditsGranted,
            creditsRevoked: 0,
            status: "GRANTED",
          });
          bonusBalance += input.creditsGranted;
          return { applied: true };
        },
        async applyDiscoveryTopupRefunded(input: DiscoveryTopupRefundInput) {
          const found = [...purchases.values()].find((p) => p.paymentIntentId === input.externalPaymentIntentId);
          if (!found) return { matched: false };
          const ratio = Math.min(1, input.amountRefundedCents / Math.max(found.amountCents, input.amountCapturedCents));
          const targetRevoked = Math.min(found.creditsGranted, Math.max(found.creditsRevoked, Math.ceil(ratio * found.creditsGranted)));
          const delta = Math.max(0, targetRevoked - found.creditsRevoked);
          found.creditsRevoked = targetRevoked;
          found.status = targetRevoked >= found.creditsGranted ? "REFUNDED" : "PARTIALLY_REFUNDED";
          bonusBalance = Math.max(0, bonusBalance - delta);
          return { matched: true };
        },
        async applyDiscoveryTopupDisputed(input: DiscoveryTopupDisputeInput) {
          const found = [...purchases.values()].find((p) => p.paymentIntentId === input.externalPaymentIntentId);
          if (!found) return { matched: false };
          const delta = Math.max(0, found.creditsGranted - found.creditsRevoked);
          found.creditsRevoked = found.creditsGranted;
          found.status = "DISPUTED";
          bonusBalance = Math.max(0, bonusBalance - delta);
          return { matched: true };
        },
      };
      return fn(tx);
    },
  };

  const baseWebhookOpts = {
    webhookSecret: secret,
    liveBillingEnabled: true,
    expectedLivemode: false,
    allowBountyPayments: false,
    requiredAppTag: "getreqs",
    expectedProPriceId: "price_pro_annual",
    expectedTopupUnitPriceId: "price_unit_1usd",
    topupMinDollars: 5,
    topupMaxDollars: 100,
    runner,
    now,
  };

  // 1. Valid $12 top-up (even with Stripe Tax adding $0.96 -> amount_total=1296, amount_subtotal=1200)
  const topupEvent = JSON.stringify({
    id: "evt_topup_1",
    type: "checkout.session.completed",
    created: 1_767_225_600,
    livemode: false,
    data: {
      object: {
        id: "cs_topup_12",
        mode: "payment",
        payment_status: "paid",
        customer: "cus_bound_1",
        payment_intent: "pi_topup_12",
        amount_subtotal: 1200,
        amount_total: 1296,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const deliver = (rawBody: string, extra = {}) => processStripeWebhookEvent({
    ...baseWebhookOpts, rawBody, signatureHeader: signStripe(rawBody, secret), ...extra,
  });
  const price = async () => ({ hasMore: false, items: [
    { priceId: "price_unit_1usd", unitAmountCents: 100, currency: "usd", quantity: 12 },
  ] });
  assert.equal((await deliver(topupEvent)).ok, false);
  assert.equal((await deliver(topupEvent.replace("1296","100"), { verifyTopupLineItems: price })).ok, false);
  assert.equal((await deliver(topupEvent.replace("amount_subtotal","missing"), { verifyTopupLineItems: price })).ok, false);
  assert.equal((await deliver(topupEvent.replace('"creditsPerDollar":"10"', '"creditsPerDollar":"999"'), { verifyTopupLineItems: price })).ok, false);
  const outage = await deliver(topupEvent, { verifyTopupLineItems: async () => { throw Error("offline"); } });
  assert.equal(outage.statusCode, 503);
  assert.equal(bonusBalance, 0);
  assert.equal(processed.size, 0);
  const granted = await processStripeWebhookEvent({
    ...baseWebhookOpts,
    rawBody: topupEvent,
    signatureHeader: signStripe(topupEvent, secret),
    verifyTopupLineItems: async () => ({
      hasMore: false,
      items: [{ priceId: "price_unit_1usd", unitAmountCents: 100, currency: "usd", quantity: 12 }],
    }),
  });
  assert.equal(granted.ok, true);
  assert.equal(bonusBalance, 120);

  // 2. Duplicate delivery is idempotent (no double-credit!)
  const dup = await processStripeWebhookEvent({
    ...baseWebhookOpts,
    rawBody: topupEvent,
    signatureHeader: signStripe(topupEvent, secret),
    verifyTopupLineItems: async () => ({
      hasMore: false,
      items: [{ priceId: "price_unit_1usd", unitAmountCents: 100, currency: "usd", quantity: 12 }],
    }),
  });
  assert.equal(dup.ok, true);
  if (dup.ok) assert.equal(dup.duplicate, true);
  assert.equal(bonusBalance, 120);

  // 3. Mismatched line-item price ID is rejected with 400
  const spoofedEvent = JSON.stringify({
    id: "evt_topup_spoof",
    type: "checkout.session.completed",
    created: 1_767_225_601,
    livemode: false,
    data: {
      object: {
        id: "cs_topup_spoof",
        mode: "payment",
        payment_status: "paid",
        customer: "cus_bound_1",
        payment_intent: "pi_topup_spoof",
        amount_subtotal: 1000,
        amount_total: 1000,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const rejected = await processStripeWebhookEvent({
    ...baseWebhookOpts,
    rawBody: spoofedEvent,
    signatureHeader: signStripe(spoofedEvent, secret),
    verifyTopupLineItems: async () => ({
      hasMore: false,
      items: [{ priceId: "price_wrong_item", unitAmountCents: 100, currency: "usd", quantity: 10 }],
    }),
  });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.statusCode, 400);
  assert.equal(bonusBalance, 120);

  // 4. Below $5 minimum rejected with 400
  const tinyEvent = JSON.stringify({
    id: "evt_topup_tiny",
    type: "checkout.session.completed",
    created: 1_767_225_602,
    livemode: false,
    data: {
      object: {
        id: "cs_topup_tiny",
        mode: "payment",
        payment_status: "paid",
        customer: "cus_bound_1",
        payment_intent: "pi_topup_tiny",
        amount_subtotal: 300,
        amount_total: 300,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const tinyRes = await processStripeWebhookEvent({
    ...baseWebhookOpts,
    rawBody: tinyEvent,
    signatureHeader: signStripe(tinyEvent, secret),
  });
  assert.equal(tinyRes.ok, false);
  assert.equal(bonusBalance, 120);

  // 5. Partial refund ($4 of $12) revokes 40 credits (120 -> 80)
  const partialRefundEvent = JSON.stringify({
    id: "evt_topup_refund_1",
    type: "charge.refunded",
    created: 1_767_225_603,
    livemode: false,
    data: {
      object: {
        payment_intent: "pi_topup_12",
        amount_refunded: 400,
        amount_captured: 1200,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const refRes = await processStripeWebhookEvent({
    ...baseWebhookOpts,
    expectedTopupUnitPriceId: undefined, // disabling new sales must not disable reversals
    rawBody: partialRefundEvent,
    signatureHeader: signStripe(partialRefundEvent, secret),
  });
  assert.equal(refRes.ok, true);
  assert.equal(bonusBalance, 80);

  // 6. Dispute (even without Charge.metadata copied onto Dispute) revokes remaining 80 credits -> 0
  const disputeEvent = JSON.stringify({
    id: "evt_topup_dispute_1",
    type: "charge.dispute.created",
    created: 1_767_225_604,
    livemode: false,
    data: {
      object: {
        payment_intent: "pi_topup_12",
        amount: 800,
        currency: "usd",
        metadata: {},
      },
    },
  });
  const early = disputeEvent.replace("pi_topup_12", "pi_not_yet");
  assert.equal((await deliver(early, { identifyTopupIntent: async () => true })).statusCode, 409);
  assert.equal((await deliver(early, { identifyTopupIntent: async () => false })).statusCode, 200);
  assert.equal(processed.has("evt_topup_dispute_1"), false);
  const dispRes = await processStripeWebhookEvent({
    ...baseWebhookOpts,
    rawBody: disputeEvent,
    signatureHeader: signStripe(disputeEvent, secret),
  });
  assert.equal(dispRes.ok, true);
  assert.equal(bonusBalance, 0);
});

test("reserveDiscoveryAllowance spends monthly credits first, falls back to bonus credits, bypasses shared capacity only with paid consent, and refunds exact bucket", async () => {
  let monthlyRemaining = 1;
  let monthlyRefunds = 0;
  let bonusBalance = 2;


  const creditRepo: DiscoveryBonusCreditRepository = {
    async getBonusCredits() {
      return bonusBalance;
    },
    async reserveBonusCredit() {
      if (bonusBalance <= 0) return null;
      bonusBalance -= 1;
      return { ok: true, remaining: bonusBalance, release: async () => { bonusBalance += 1; } };
    },
  };

  const enforceMonthly = async (): Promise<MonthlyQuotaOutcome> => {
    if (monthlyRemaining > 0) {
      monthlyRemaining -= 1;
      return {
        ok: true,
        remaining: monthlyRemaining,
        limit: 8,
        resetAtMs: Date.now() + 86_400_000,
        release: async () => {
          monthlyRemaining += 1;
          monthlyRefunds += 1;
        },
      };
    }
    return {
      ok: false,
      response: Response.json(
        {
          error: "Monthly allowance reached.",
          scope: "personal",
          quota: { remaining: 0, limit: 8, windowDays: 30 },
        },
        { status: 429 },
      ),
    };
  };

  // 1. First call spends monthly bucket (bonus untouched at 2)
  const r1 = await reserveDiscoveryAllowance({
    userId: "u1",
    monthlyLimit: 8,
    allowPaidCredit: true,
    enforceMonthly,
    creditRepo,
  });
  assert.equal(r1.ok, true);
  if (!r1.ok) return;
  assert.equal(r1.source, "monthly");
  assert.equal(bonusBalance, 2);
  // Refund returns strictly to monthly bucket
  await r1.release();
  assert.equal(monthlyRefunds, 1);
  assert.equal(monthlyRemaining, 1);
  assert.equal(bonusBalance, 2);

  // Consume that monthly slot permanently
  const r1b = await reserveDiscoveryAllowance({
    userId: "u1",
    monthlyLimit: 8,
    allowPaidCredit: true,
    enforceMonthly,
    creditRepo,
  });
  assert.equal(r1b.ok, true);
  assert.equal(monthlyRemaining, 0);

  // 2. Monthly exhausted -> falls back to bonus credit (2 -> 1), refunding back to bonus on release!
  const r2 = await reserveDiscoveryAllowance({
    userId: "u1",
    monthlyLimit: 8,
    allowPaidCredit: true,
    enforceMonthly,
    creditRepo,
  });
  assert.equal(r2.ok, true);
  if (!r2.ok) return;
  assert.equal(r2.source, "bonus");
  assert.equal(bonusBalance, 1);
  await r2.release();
  assert.equal(bonusBalance, 2);
  assert.equal(monthlyRemaining, 0);

  const reserve = (allowPaidCredit: boolean, status: 429 | 503) => reserveDiscoveryAllowance({
    userId: "u1", monthlyLimit: 8, creditRepo, allowPaidCredit,
    enforceMonthly: async () => ({ ok: false, response: Response.json({
      scope: "shared", quota: { remaining: 6, limit: 8, windowDays: 30 },
      sharedQuota: { remaining: 0, limit: 12 },
    }, { status }) }),
  });
  const prompt = await reserve(false, 429);
  assert.ok(!prompt.ok && prompt.scope === "shared" && prompt.bonusCredits === 2);
  assert.equal(bonusBalance, 2);
  const paid = await reserve(true, 429);
  assert.ok(paid.ok && paid.source === "bonus" && paid.quota.remaining === 6);
  assert.equal(bonusBalance, 1);
  await Promise.all([paid.release(), paid.release()]);
  const unavailable = await reserve(true, 503);
  assert.ok(!unavailable.ok && unavailable.statusCode === 503);
  assert.equal(bonusBalance, 2);
  const noConsent = await reserveDiscoveryAllowance({
    userId: "u1", monthlyLimit: 8, creditRepo, allowPaidCredit: false, enforceMonthly,
  });
  assert.ok(!noConsent.ok && noConsent.scope === "personal" && noConsent.bonusCredits === 2);

  // 4. Both monthly (0) and bonus (0) exhausted -> 429 personal with bonusCredits: 0
  bonusBalance = 0;
  const r4 = await reserveDiscoveryAllowance({
    userId: "u1",
    monthlyLimit: 8,
    allowPaidCredit: true,
    enforceMonthly,
    creditRepo,
  });
  assert.equal(r4.ok, false);
  if (!r4.ok) {
    assert.equal(r4.statusCode, 429);
    assert.equal(r4.scope, "personal");
    assert.equal(r4.bonusCredits, 0);
  }
});

test("Migration #18 DDL and health route verify AiCreditPurchase and User.aiDiscoveryBonusCredits", () => {
  const migration = readFileSync(
    path.join(process.cwd(), "prisma/migrations/20270101010000_ai_discovery_credit_topups/migration.sql"),
    "utf8",
  );
  assert.match(migration, /ADD COLUMN "aiDiscoveryBonusCredits"/);
  assert.match(migration, /CREATE TABLE "AiCreditPurchase"/);
  assert.match(migration, /CHECK \("aiDiscoveryBonusCredits" >= 0\)/);
  assert.match(migration, /"AiCreditPurchase_stripeCheckoutSessionId_key"/);

  const health = readFileSync(path.join(process.cwd(), "src/app/api/health/route.ts"), "utf8");
  assert.match(health, /'AiCreditPurchase'/);
  assert.match(health, /\('User', 'aiDiscoveryBonusCredits'\)/);
  assert.match(health, /has_table_privilege\('"AiCreditPurchase"', 'UPDATE'\)/);
});

test("discovery sales require discovery access and respect the $100 hard ceiling", () => {
  const enabled = { aiDiscoveryEnabled: true, allowReadOnlyPreview: false, proBillingEnabled: true };
  const user = makeProUser();
  assert.equal(canBuyDiscoveryCredits(enabled, user, {}), true);
  assert.equal(canBuyDiscoveryCredits(enabled, user, { AI_PILOT_EMAIL: "other@example.org" }), false);
  assert.equal(canBuyDiscoveryCredits({ ...enabled, aiDiscoveryEnabled: false }, user, {}), false);
  assert.equal(canBuyDiscoveryCredits({ ...enabled, allowReadOnlyPreview: true }, user, {}), false);
  assert.equal(canBuyDiscoveryCredits(enabled, null, {}), false);
  const cfg = loadDiscoveryTopupConfig({ AI_DISCOVERY_TOPUP_MAX_DOLLARS: "500" });
  assert.equal(validateTopupDollarAmount(101, cfg).ok, false);
  assert.deepEqual(validateTopupDollarAmount(100, cfg), { ok: true, dollars: 100, amountCents: 10000, credits: 1000 });
});

test("paused-sales webhook fulfillment handles $5 min purchase, out-of-order 409 retries, duplicate delivery, $1 partial refund, remaining $4 refund, and dispute reordering", async () => {
  const secret = "whsec_paused_sales_secret";
  const now = new Date(1_767_225_600 * 1000);
  const processed = new Set<string>();
  const purchases = new Map<
    string,
    {
      sessionId: string;
      paymentIntentId: string;
      amountCents: number;
      creditsGranted: number;
      creditsRefunded: number;
      creditsRevoked: number;
      disputed: boolean;
      disputeClosed: boolean;
    }
  >();
  let bonusBalance = 0;

  // Simulate paused sales (AI_DISCOVERY_TOPUP_SALES_ENABLED=false) with STRIPE_TOPUP_UNIT_PRICE_ID retained
  const pausedTopup = loadDiscoveryTopupConfig({
    BILLING_PROVIDER: "stripe",
    LIVE_BILLING_ENABLED: "true",
    STRIPE_TOPUP_UNIT_PRICE_ID: "price_unit_1usd",
    AI_DISCOVERY_TOPUP_SALES_ENABLED: "false",
  });
  assert.equal(pausedTopup.salesEnabled, false);
  assert.equal(pausedTopup.fulfillmentEnabled, true);

  const runner: TransactionalWebhookRunner = {
    async runInTransaction(fn) {
      const tx: StripeWebhookTransactionContext = {
        async claimEvent({ stripeEventId }) {
          return processed.has(stripeEventId) ? "ALREADY_PROCESSED" : "CLAIMED";
        },
        async markProcessed(stripeEventId) {
          processed.add(stripeEventId);
        },
        async applySubscriptionState() {
          return { applied: true };
        },
        async applyRewardFunded() {},
        async applyRewardRefunded() {},
        async applyRewardDisputed() {},
        async applyDiscoveryTopupGranted(input: DiscoveryTopupGrantedInput) {
          if (purchases.has(input.checkoutSessionId)) return { applied: false };
          purchases.set(input.checkoutSessionId, {
            sessionId: input.checkoutSessionId,
            paymentIntentId: input.externalPaymentIntentId,
            amountCents: input.amountCents,
            creditsGranted: input.creditsGranted,
            creditsRefunded: 0,
            creditsRevoked: 0,
            disputed: false,
            disputeClosed: false,
          });
          bonusBalance += input.creditsGranted;
          return { applied: true };
        },
        async applyDiscoveryTopupRefunded(input: DiscoveryTopupRefundInput) {
          const found = [...purchases.values()].find((p) => p.paymentIntentId === input.externalPaymentIntentId);
          if (!found) return { matched: false };
          const nextRefunded = Math.max(
            found.creditsRefunded,
            Math.ceil((input.amountRefundedCents * found.creditsGranted) / input.amountCapturedCents),
          );
          const nextRevoked = found.disputed ? found.creditsGranted : nextRefunded;
          const delta = Math.max(0, nextRevoked - found.creditsRevoked);
          found.creditsRefunded = nextRefunded;
          found.creditsRevoked = nextRevoked;
          bonusBalance = Math.max(0, bonusBalance - delta);
          return { matched: true };
        },
        async applyDiscoveryTopupDisputed(input: DiscoveryTopupDisputeInput) {
          const found = [...purchases.values()].find((p) => p.paymentIntentId === input.externalPaymentIntentId);
          if (!found) return { matched: false };
          if (found.disputeClosed) return { matched: true };
          const prevRevoked = found.creditsRevoked;
          found.disputed = input.resolution !== "won";
          found.disputeClosed = Boolean(input.resolution);
          const nextRevoked = found.disputed ? found.creditsGranted : found.creditsRefunded;
          const delta = nextRevoked - prevRevoked;
          found.creditsRevoked = nextRevoked;
          bonusBalance = Math.max(0, bonusBalance - delta);
          return { matched: true };
        },
      };
      return fn(tx);
    },
  };

  const deliver = (rawBody: string, extra = {}) =>
    processStripeWebhookEvent({
      rawBody,
      signatureHeader: signStripe(rawBody, secret),
      webhookSecret: secret,
      liveBillingEnabled: true,
      expectedLivemode: false,
      allowBountyPayments: false,
      requiredAppTag: "getreqs",
      expectedProPriceId: "price_pro_annual",
      ...(pausedTopup.fulfillmentEnabled && pausedTopup.unitPriceId
        ? {
            expectedTopupUnitPriceId: pausedTopup.unitPriceId,
            topupMinDollars: pausedTopup.minDollars,
            topupMaxDollars: pausedTopup.maxDollars,
            verifyTopupLineItems: async () => ({
              hasMore: false,
              items: [{ priceId: "price_unit_1usd", unitAmountCents: 100, currency: "usd", quantity: 5 }],
            }),
          }
        : {}),
      runner,
      now,
      ...extra,
    });

  // 1. Out-of-order tagged refund arriving BEFORE checkout.session.completed returns retryable 409 (not 400!)
  const partial1UsdRefund = JSON.stringify({
    id: "evt_paused_refund_1usd",
    type: "charge.refunded",
    created: 1_767_225_601,
    livemode: false,
    data: {
      object: {
        payment_intent: "pi_min_5usd",
        amount_refunded: 100,
        amount_captured: 500,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const earlyRefund = await deliver(partial1UsdRefund);
  assert.equal(earlyRefund.ok, false);
  if (!earlyRefund.ok) assert.equal(earlyRefund.statusCode, 409);
  assert.equal(processed.has("evt_paused_refund_1usd"), false);

  // 2. Out-of-order tagged dispute arriving BEFORE checkout.session.completed also returns retryable 409
  const taggedDispute = JSON.stringify({
    id: "evt_paused_dispute_early",
    type: "charge.dispute.created",
    created: 1_767_225_601,
    livemode: false,
    data: {
      object: {
        payment_intent: "pi_min_5usd",
        amount: 500,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", userId: "user_pro_1" },
      },
    },
  });
  const earlyDispute = await deliver(taggedDispute);
  assert.equal(earlyDispute.ok, false);
  if (!earlyDispute.ok) assert.equal(earlyDispute.statusCode, 409);

  // 3. In-flight $5 minimum purchase (5 x $1 unit Price) fulfills +50 credits while sales are paused
  const minCheckout = JSON.stringify({
    id: "evt_paused_checkout_5usd",
    type: "checkout.session.completed",
    created: 1_767_225_600,
    livemode: false,
    data: {
      object: {
        id: "cs_min_5usd",
        mode: "payment",
        payment_status: "paid",
        customer: "cus_bound_1",
        payment_intent: "pi_min_5usd",
        amount_subtotal: 500,
        amount_total: 500,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const grantRes = await deliver(minCheckout);
  assert.equal(grantRes.ok, true);
  assert.equal(bonusBalance, 50);

  // 4. Duplicate delivery of checkout.session.completed is idempotent
  const dupRes = await deliver(minCheckout);
  assert.equal(dupRes.ok, true);
  if (dupRes.ok) assert.equal(dupRes.duplicate, true);
  assert.equal(bonusBalance, 50);

  // 5. Retried $1 partial refund revokes 10 credits (50 -> 40)
  const ref1Res = await deliver(partial1UsdRefund);
  assert.equal(ref1Res.ok, true);
  assert.equal(bonusBalance, 40);

  // 6. Dispute holds remaining 40 credits (40 -> 0), then closing dispute as "won" restores non-refunded 40 credits!
  const dispCreated = await deliver(taggedDispute);
  assert.equal(dispCreated.ok, true);
  assert.equal(bonusBalance, 0);

  const dispWon = JSON.stringify({
    id: "evt_paused_dispute_won",
    type: "charge.dispute.closed",
    created: 1_767_225_605,
    livemode: false,
    data: {
      object: {
        payment_intent: "pi_min_5usd",
        amount: 500,
        currency: "usd",
        status: "won",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", userId: "user_pro_1" },
      },
    },
  });
  const dispWonRes = await deliver(dispWon);
  assert.equal(dispWonRes.ok, true);
  assert.equal(bonusBalance, 40);

  // 7. Remaining $4 refund (cumulative 500/500 cents) revokes final 40 credits (40 -> 0, never negative)
  const fullRefund = JSON.stringify({
    id: "evt_paused_refund_full",
    type: "charge.refunded",
    created: 1_767_225_606,
    livemode: false,
    data: {
      object: {
        payment_intent: "pi_min_5usd",
        amount_refunded: 500,
        amount_captured: 500,
        currency: "usd",
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", creditsPerDollar: "10", userId: "user_pro_1" },
      },
    },
  });
  const fullRefRes = await deliver(fullRefund);
  assert.equal(fullRefRes.ok, true);
  assert.equal(bonusBalance, 0);

  // Verify webhook route wires fulfillmentEnabled (not salesEnabled) and ProMembershipPanel surfaces retained lapsed-Pro balance
  const webhookRouteSrc = readFileSync(path.join(process.cwd(), "src/app/api/webhooks/stripe/route.ts"), "utf8");
  assert.match(webhookRouteSrc, /topupConfig\.fulfillmentEnabled && topupConfig\.unitPriceId/);
  const panelSrc = readFileSync(path.join(process.cwd(), "src/components/ProMembershipPanel.tsx"), "utf8");
  assert.match(panelSrc, /retained discovery bonus/);
});
