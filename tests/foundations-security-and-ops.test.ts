import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SlidingWindowRateLimiter,
  buildRateLimitHeaders,
  extractClientIp,
  parseTrustedProxyMode,
  validateAbuseReportInput,
} from "../src/lib/abuse-controls.ts";
import {
  executeAdminModerationAction,
  listAbuseReports,
  submitAbuseReport,
  type AbuseReportRecord,
  type AbuseReportRepository,
  type ModerationAuditRecord,
} from "../src/lib/abuse-reports-service.ts";
import { MockBillingProvider } from "../src/lib/billing/mock.ts";
import { StripeBillingProvider } from "../src/lib/billing/stripe.ts";
import {
  MAX_STRIPE_WEBHOOK_BYTES,
  WebhookBindingError,
  computeStripeWebhookSignature,
  evaluateSubscriptionWatermark,
  processStripeWebhookEvent,
  verifyStripeWebhookSignature,
  type StripeWebhookTransactionContext,
  type TransactionalWebhookRunner,
} from "../src/lib/billing/stripe-webhook.ts";
import { calculatePlatformFeeCents } from "../src/lib/billing/types.ts";
import { formatBountyAmount, formatBountyDetailLabel, formatBountyListLabel } from "../src/lib/bounty-display.ts";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";
import { ConflictError } from "../src/lib/errors.ts";
import { handlePostProjectImage } from "../src/lib/image-route-handlers.ts";
import { createLocalFileImageStore } from "../src/lib/image-storage.ts";
import { POST as stripeWebhookRoutePost } from "../src/app/api/webhooks/stripe/route.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("exact-cent preservation in display formatting, fee math, and Connect onboarding recovery", async () => {
  assert.equal(formatBountyAmount(150_000), "$1,500");
  assert.equal(formatBountyAmount(125_050), "$1,250.50");
  assert.equal(formatBountyAmount(99), "$0.99");
  assert.equal(formatBountyAmount(1_005), "$10.05");
  assert.equal(
    formatBountyListLabel({ amountCents: 125_050, status: "FUNDED", provider: "MOCK" }),
    "$1,250.50 Reward (Simulated · Mock)",
  );
  assert.equal(
    formatBountyDetailLabel({ amountCents: 125_050, status: "FUNDED", provider: "STRIPE" }),
    "$1,250.50 Reward (FUNDED)",
  );

  // Exact integer cent rounding for configurable fee basis points (500 bps = local simulation default)
  assert.equal(calculatePlatformFeeCents(10_000, 500), 500);
  assert.equal(calculatePlatformFeeCents(125_050, 500), 6_253);
  assert.equal(calculatePlatformFeeCents(10_000, 0), 0);

  // Mock Connect failure/onboarding recovery: PENDING_ONBOARDING -> PAID once enabled
  const mockBilling = new MockBillingProvider(500);
  const pending = await mockBilling.releasePayout({
    bountyId: "b_1",
    projectId: "p_1",
    solutionId: "s_1",
    recipientId: "u_2",
    recipientConnectAccountId: null,
    recipientPayoutsEnabled: false,
    amountCents: 125_050,
    currency: "usd",
  });
  assert.equal(pending.status, "PENDING_ONBOARDING");

  const recovered = await mockBilling.releasePayout({
    bountyId: "b_1",
    projectId: "p_1",
    solutionId: "s_1",
    recipientId: "u_2",
    recipientConnectAccountId: "acct_mock_ready",
    recipientPayoutsEnabled: true,
    amountCents: 125_050,
    currency: "usd",
  });
  assert.equal(recovered.status, "PAID");
  assert.ok(recovered.externalTransferId);
});

test("Stripe adapter fails closed, webhook route is unconditionally 503, and APP_URL/AUTH_URL mismatch is caught", async () => {
  const provider = new StripeBillingProvider({
    secretKey: "synthetic-disabled-provider",
    officialPriceId: "price_placeholder",
    appUrl: "https://app.example.invalid",
    feeBps: 500,
    liveBillingEnabled: false,
  });

  await assert.rejects(() => provider.createOfficialSubscription("u1", "a@example.com"), /LIVE_BILLING_ENABLED/);
  await assert.rejects(() => provider.cancelOfficialSubscription("sub_1"), /LIVE_BILLING_ENABLED/);
  await assert.rejects(
    () => provider.fundBounty({ projectId: "p1", requesterId: "u1", amountCents: 10000 }),
    /LIVE_BILLING_ENABLED/,
  );
  await assert.rejects(
    () =>
      provider.releasePayout({
        bountyId: "b1",
        projectId: "p1",
        solutionId: "s1",
        recipientId: "u2",
        recipientConnectAccountId: "acct_1",
        recipientPayoutsEnabled: true,
        amountCents: 10000,
        currency: "usd",
      }),
    /LIVE_BILLING_ENABLED/,
  );
  await assert.rejects(
    () => provider.refundBounty({ externalPaymentIntentId: "pi_1", amountCents: 10000 }),
    /LIVE_BILLING_ENABLED/,
  );

  // Source audit: no "Escrow-held" claim and no "?bounty=funded" redirect proof
  const stripeSrc = read("src/lib/billing/stripe.ts");
  assert.doesNotMatch(stripeSrc, /Escrow-held/i);
  assert.doesNotMatch(stripeSrc, /\?bounty=funded/);
  assert.match(stripeSrc, /\?checkout=returned/);

  // HTTP webhook route returns UNCONDITIONAL 503 even if env vars happen to be populated
  const prevBill = process.env.BILLING_PROVIDER;
  const prevLive = process.env.LIVE_BILLING_ENABLED;
  const prevWh = process.env.STRIPE_WEBHOOK_SECRET;
  try {
    process.env.BILLING_PROVIDER = "stripe";
    process.env.LIVE_BILLING_ENABLED = "true";
    process.env.STRIPE_WEBHOOK_SECRET = "whsec_placeholder_ignored";
    const routeRes = await stripeWebhookRoutePost(new Request("https://app.example.invalid/api/webhooks/stripe", { method: "POST" }));
    assert.equal(routeRes.status, 503);
  } finally {
    if (prevBill === undefined) delete process.env.BILLING_PROVIDER;
    else process.env.BILLING_PROVIDER = prevBill;
    if (prevLive === undefined) delete process.env.LIVE_BILLING_ENABLED;
    else process.env.LIVE_BILLING_ENABLED = prevLive;
    if (prevWh === undefined) delete process.env.STRIPE_WEBHOOK_SECRET;
    else process.env.STRIPE_WEBHOOK_SECRET = prevWh;
  }

  // APP_URL vs AUTH_URL origin mismatch triggers a readiness error
  const cfg = loadConfig({ PLATFORM_MODE: "hosted", APP_URL: "http://127.0.0.1:55840" });
  const mismatch = validateRuntimeReadiness(cfg, {
    NODE_ENV: "development",
    APP_URL: "http://127.0.0.1:55840",
    AUTH_URL: "http://localhost:55840",
  });
  assert.equal(mismatch.ready, false);
  assert.ok(mismatch.errors.some((e) => /origins must match/i.test(e)));
});

function createTransactionalMemoryRunner(options?: { failFirstFunding?: boolean; failFirstSub?: boolean }) {
  const events = new Map<string, { status: string; attempts: number }>();
  const subs = new Map<
    string,
    { userId: string; status: string; lastStripeEventCreatedAt: Date | null; lastStripeEventId: string | null }
  >();
  const bounties = new Map<
    string,
    {
      projectId: string;
      requesterId: string;
      provider: "STRIPE" | "MOCK";
      amountCents: number;
      platformFeeCents: number;
      currency: string;
      status: string;
      checkoutSessionId: string;
      paymentIntentId: string | null;
    }
  >();
  let failOnce = Boolean(options?.failFirstFunding);
  let failSubOnce = Boolean(options?.failFirstSub);
  let mutationCount = 0;

  const inFlight = new Set<string>();

  const runner: TransactionalWebhookRunner = {
    async runInTransaction<T>(fn: (tx: StripeWebhookTransactionContext) => Promise<T>): Promise<T> {
      // Per-transaction isolated write-set (mirrors PostgreSQL MVCC: rollback never clobbers another committed tx!)
      const stagedEvents = new Map<string, { status: string; attempts: number }>();
      const stagedSubs = new Map<
        string,
        { userId: string; status: string; lastStripeEventCreatedAt: Date | null; lastStripeEventId: string | null }
      >();
      const stagedBounties = new Map<
        string,
        {
          projectId: string;
          requesterId: string;
          provider: "STRIPE" | "MOCK";
          amountCents: number;
          platformFeeCents: number;
          currency: string;
          status: string;
          checkoutSessionId: string;
          paymentIntentId: string | null;
        }
      >();
      let claimedId: string | null = null;
      let stagedMutations = 0;

      const ctx: StripeWebhookTransactionContext = {
        async claimEvent({ stripeEventId }) {
          if (inFlight.has(stripeEventId)) return "IN_FLIGHT";
          const cur = events.get(stripeEventId);
          if (!cur) {
            inFlight.add(stripeEventId);
            claimedId = stripeEventId;
            stagedEvents.set(stripeEventId, { status: "PROCESSING", attempts: 1 });
            return "CLAIMED";
          }
          if (cur.status === "PROCESSED") return "ALREADY_PROCESSED";
          if (cur.status === "FAILED") {
            inFlight.add(stripeEventId);
            claimedId = stripeEventId;
            stagedEvents.set(stripeEventId, { status: "PROCESSING", attempts: cur.attempts + 1 });
            return "CLAIMED";
          }
          return "IN_FLIGHT";
        },
        async markProcessed(stripeEventId) {
          const cur = stagedEvents.get(stripeEventId) ?? events.get(stripeEventId);
          if (cur) stagedEvents.set(stripeEventId, { ...cur, status: "PROCESSED" });
        },
        async applySubscriptionState(input) {
          const cur = stagedSubs.get(input.externalSubscriptionId) ?? subs.get(input.externalSubscriptionId) ?? null;
          const decision = evaluateSubscriptionWatermark({
            existing: cur,
            incomingStatus: input.status,
            incomingEventCreatedAt: input.eventCreatedAt,
            incomingStripeEventId: input.stripeEventId,
          });
          if (decision.action === "IGNORE_STALE") {
            return { applied: false, reason: decision.reason };
          }
          if (decision.action === "FAIL_CLOSED_AMBIGUOUS") {
            throw new WebhookBindingError(409, "Ambiguous equal event.created timestamp");
          }
          if (failSubOnce) {
            failSubOnce = false;
            throw new Error("Simulated mid-tx subscription crash");
          }
          stagedSubs.set(input.externalSubscriptionId, {
            userId: cur?.userId ?? input.userId ?? "u1",
            status: input.status,
            lastStripeEventCreatedAt: input.eventCreatedAt,
            lastStripeEventId: input.stripeEventId,
          });
          stagedMutations += 1;
          return { applied: true };
        },
        async applyRewardFunded(input) {
          const orig = stagedBounties.get(input.projectId) ?? bounties.get(input.projectId);
          if (!orig) throw new WebhookBindingError(400, "Missing reward");
          const b = { ...orig };
          if (b.provider !== "STRIPE") throw new WebhookBindingError(400, "Non-STRIPE reward");
          if (b.requesterId !== input.requesterId) throw new WebhookBindingError(400, "Requester mismatch");
          if (b.currency !== input.currency) throw new WebhookBindingError(400, "Currency mismatch");
          if (b.amountCents + b.platformFeeCents !== input.amountTotalCents) {
            throw new WebhookBindingError(400, "Total cents mismatch");
          }
          if (b.checkoutSessionId !== input.checkoutSessionId) {
            throw new WebhookBindingError(400, "Checkout session mismatch");
          }
          if (failOnce) {
            failOnce = false;
            throw new Error("Simulated mid-transaction DB crash");
          }
          b.status = "FUNDED";
          b.paymentIntentId = input.externalPaymentIntentId;
          stagedBounties.set(input.projectId, b);
          stagedMutations += 1;
        },
        async applyRewardRefunded(input) {
          const orig = [...bounties.values()].find((x) => x.paymentIntentId === input.externalPaymentIntentId);
          if (!orig) throw new WebhookBindingError(400, "Missing reward");
          if (orig.status === "RELEASED") throw new WebhookBindingError(409, "Already released");
          stagedBounties.set(orig.projectId, { ...orig, status: "REFUNDED" });
          stagedMutations += 1;
        },
        async applyRewardDisputed(input) {
          const orig = [...bounties.values()].find((x) => x.paymentIntentId === input.externalPaymentIntentId);
          if (!orig) throw new WebhookBindingError(400, "Missing reward");
          stagedBounties.set(orig.projectId, { ...orig, status: "DISPUTED" });
          stagedMutations += 1;
        },
      };

      try {
        const result = await fn(ctx);
        // Atomic commit
        for (const [k, v] of stagedEvents) events.set(k, v);
        for (const [k, v] of stagedSubs) subs.set(k, v);
        for (const [k, v] of stagedBounties) bounties.set(k, v);
        mutationCount += stagedMutations;
        return result;
      } finally {
        if (claimedId) inFlight.delete(claimedId);
      }
    },
    async recordFailure({ stripeEventId }) {
      const cur = events.get(stripeEventId);
      events.set(stripeEventId, { status: "FAILED", attempts: (cur?.attempts ?? 0) + 1 });
    },
  };

  return { runner, events, subs, bounties, getMutationCount: () => mutationCount };
}

test("Transactional Stripe webhook processor handles bindings, concurrency, crash/retry, out-of-order subs, and rotated sigs", async () => {
  const secret = "whsec_synthetic_test_only_secret";
  const now = new Date("2026-12-20T18:00:00Z");
  const nowSec = Math.floor(now.getTime() / 1000);
  const sign = (body: Buffer | string, ts = nowSec) =>
    `t=${ts},v1=${"0".repeat(64)},v1=${computeStripeWebhookSignature(body, ts, secret)}`;

  // 1. Multibyte UTF-8 raw bytes + rotated multi-v1 header verification + oversized 413
  const utf8Body = Buffer.from(JSON.stringify({ id: "evt_utf8", type: "checkout.session.completed", note: "€—✓" }), "utf8");
  assert.equal(verifyStripeWebhookSignature(utf8Body, sign(utf8Body), secret, { nowSeconds: nowSec }).ok, true);
  assert.equal(
    verifyStripeWebhookSignature(Buffer.concat([utf8Body, Buffer.from(" ")]), sign(utf8Body), secret, { nowSeconds: nowSec }).ok,
    false,
  );
  assert.equal(
    verifyStripeWebhookSignature(utf8Body, sign(utf8Body, nowSec - 600), secret, { nowSeconds: nowSec }).ok,
    false,
  );

  const state = createTransactionalMemoryRunner({ failFirstFunding: true });
  state.bounties.set("p_1", {
    projectId: "p_1",
    requesterId: "u_req",
    provider: "STRIPE",
    amountCents: 100_000,
    platformFeeCents: 5_000,
    currency: "usd",
    status: "UNFUNDED",
    checkoutSessionId: "cs_test_123",
    paymentIntentId: null,
  });

  // Oversized body -> 413
  const huge = await processStripeWebhookEvent({
    rawBody: Buffer.alloc(MAX_STRIPE_WEBHOOK_BYTES + 1, 0x20),
    signatureHeader: sign("x"),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(huge.ok, false);
  if (!huge.ok) assert.equal(huge.statusCode, 413);

  // Livemode mismatch -> 400 (rolled back, not processed)
  const wrongModeBody = JSON.stringify({ id: "evt_live_mismatch", type: "charge.dispute.created", livemode: true, data: { object: {} } });
  const wrongMode = await processStripeWebhookEvent({
    rawBody: wrongModeBody,
    signatureHeader: sign(wrongModeBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    expectedLivemode: false,
    runner: state.runner,
    now,
  });
  assert.equal(wrongMode.ok, false);
  if (!wrongMode.ok) assert.equal(wrongMode.statusCode, 400);

  // Binding mismatch (wrong amount_total) -> 400 and NOT marked processed
  const badAmtBody = JSON.stringify({
    id: "evt_bad_amt",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        id: "cs_test_123",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_test_123",
        amount_total: 99_999,
        currency: "usd",
        metadata: { projectId: "p_1", requesterId: "u_req" },
      },
    },
  });
  const badAmt = await processStripeWebhookEvent({
    rawBody: badAmtBody,
    signatureHeader: sign(badAmtBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(badAmt.ok, false);
  if (!badAmt.ok) assert.equal(badAmt.statusCode, 400);
  assert.equal(state.bounties.get("p_1")?.status, "UNFUNDED");
  assert.equal(state.events.has("evt_bad_amt"), false);

  // Valid funding event: attempt 1 crashes mid-transaction -> rolls back cleanly (500 retryable), attempt 2 succeeds (200)
  const validFundBody = JSON.stringify({
    id: "evt_fund_1",
    type: "checkout.session.completed",
    livemode: false,
    data: {
      object: {
        id: "cs_test_123",
        mode: "payment",
        payment_status: "paid",
        payment_intent: "pi_test_123",
        amount_total: 105_000,
        currency: "usd",
        metadata: { projectId: "p_1", requesterId: "u_req" },
      },
    },
  });
  const crashAttempt = await processStripeWebhookEvent({
    rawBody: validFundBody,
    signatureHeader: sign(validFundBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(crashAttempt.ok, false);
  if (!crashAttempt.ok) {
    assert.equal(crashAttempt.statusCode, 500);
    assert.equal(crashAttempt.retryable, true);
  }
  assert.equal(state.bounties.get("p_1")?.status, "UNFUNDED");

  // Retry succeeds AND concurrent duplicate delivery applies state strictly once
  const [r1, r2] = await Promise.all([
    processStripeWebhookEvent({
      rawBody: validFundBody,
      signatureHeader: sign(validFundBody),
      webhookSecret: secret,
      liveBillingEnabled: true,
      runner: state.runner,
      now,
    }),
    processStripeWebhookEvent({
      rawBody: validFundBody,
      signatureHeader: sign(validFundBody),
      webhookSecret: secret,
      liveBillingEnabled: true,
      runner: state.runner,
      now,
    }),
  ]);
  assert.equal(r1.ok, true);
  assert.ok(
    (r2.ok && r2.duplicate) || (!r2.ok && r2.statusCode === 409 && r2.retryable === true),
    `Expected concurrent duplicate to return 200 duplicate or 409 retryable, got ${JSON.stringify(r2)}`,
  );
  // Subsequent redelivery after commit is deduplicated cleanly with 200 duplicate=true
  const r3 = await processStripeWebhookEvent({
    rawBody: validFundBody,
    signatureHeader: sign(validFundBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(r3.ok, true);
  if (r3.ok) assert.equal(r3.duplicate, true);
  assert.equal(state.bounties.get("p_1")?.status, "FUNDED");
  assert.equal(state.getMutationCount(), 1, "State must mutate strictly once across concurrent duplicates");

  // Partial refund -> 501 (policy pending, not marked processed); Dispute -> DISPUTED; Full refund -> REFUNDED
  const partialRefundBody = JSON.stringify({
    id: "evt_partial_ref",
    type: "charge.refunded",
    livemode: false,
    data: { object: { payment_intent: "pi_test_123", amount_refunded: 50_000, amount_captured: 105_000, currency: "usd" } },
  });
  const partialRef = await processStripeWebhookEvent({
    rawBody: partialRefundBody,
    signatureHeader: sign(partialRefundBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(partialRef.ok, false);
  if (!partialRef.ok) assert.equal(partialRef.statusCode, 501);
  assert.equal(state.events.has("evt_partial_ref"), false);

  const disputeBody = JSON.stringify({
    id: "evt_dispute_1",
    type: "charge.dispute.created",
    livemode: false,
    data: { object: { payment_intent: "pi_test_123", amount: 105_000, currency: "usd" } },
  });
  const dispRes = await processStripeWebhookEvent({
    rawBody: disputeBody,
    signatureHeader: sign(disputeBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(dispRes.ok, true);
  assert.equal(state.bounties.get("p_1")?.status, "DISPUTED");

  const fullRefundBody = JSON.stringify({
    id: "evt_full_ref_1",
    type: "charge.refunded",
    livemode: false,
    data: { object: { payment_intent: "pi_test_123", amount_refunded: 105_000, amount_captured: 105_000, currency: "usd" } },
  });
  const refRes = await processStripeWebhookEvent({
    rawBody: fullRefundBody,
    signatureHeader: sign(fullRefundBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(refRes.ok, true);
  assert.equal(state.bounties.get("p_1")?.status, "REFUNDED");

  // Subscription watermark ordering tests: newer, equal (fail-closed 409), stale, cancellation, missing created, and rollback
  const subState = createTransactionalMemoryRunner({ failFirstSub: true });
  // 1. Missing event.created -> 400 fail closed
  const noCreatedBody = JSON.stringify({
    id: "evt_sub_nocreated",
    type: "customer.subscription.updated",
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "active", metadata: { userId: "u_req" } } },
  });
  const noCreatedRes = await processStripeWebhookEvent({
    rawBody: noCreatedBody,
    signatureHeader: sign(noCreatedBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: subState.runner,
    now,
  });
  assert.equal(noCreatedRes.ok, false);
  if (!noCreatedRes.ok) assert.equal(noCreatedRes.statusCode, 400);

  // 2. Mid-tx crash rolls back both subscription watermark and event ledger; retry commits t=100 ACTIVE
  const activeT100 = JSON.stringify({
    id: "evt_sub_t100",
    type: "customer.subscription.updated",
    created: nowSec + 100,
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "active", metadata: { userId: "u_req" } } },
  });
  const subCrash = await processStripeWebhookEvent({
    rawBody: activeT100,
    signatureHeader: sign(activeT100),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: subState.runner,
    now,
  });
  assert.equal(subCrash.ok, false);
  if (!subCrash.ok) assert.equal(subCrash.statusCode, 500);
  assert.equal(subState.subs.has("sub_wm_1"), false, "Rolled-back subscription must not persist");

  const subRetry = await processStripeWebhookEvent({
    rawBody: activeT100,
    signatureHeader: sign(activeT100),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: subState.runner,
    now,
  });
  assert.equal(subRetry.ok, true);
  assert.equal(subState.subs.get("sub_wm_1")?.status, "ACTIVE");
  assert.equal(subState.subs.get("sub_wm_1")?.lastStripeEventId, "evt_sub_t100");

  // 3. Ambiguous EQUAL timestamp (t=100) from a DIFFERENT event ID -> FAILS CLOSED (409), rolls back, does NOT mutate or mark processed
  const equalT100DifferentEvent = JSON.stringify({
    id: "evt_sub_t100_conflict",
    type: "customer.subscription.updated",
    created: nowSec + 100,
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "past_due", metadata: { userId: "u_req" } } },
  });
  const eqRes = await processStripeWebhookEvent({
    rawBody: equalT100DifferentEvent,
    signatureHeader: sign(equalT100DifferentEvent),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: subState.runner,
    now,
  });
  assert.equal(eqRes.ok, false);
  if (!eqRes.ok) assert.equal(eqRes.statusCode, 409);
  assert.equal(subState.subs.get("sub_wm_1")?.status, "ACTIVE");
  assert.equal(subState.subs.get("sub_wm_1")?.lastStripeEventId, "evt_sub_t100");
  assert.equal(subState.events.has("evt_sub_t100_conflict"), false);

  // 4. Strictly NEWER event (t=200 PAST_DUE -> t=250 CANCELLED) advances watermark cleanly
  const pastDueT200 = JSON.stringify({
    id: "evt_sub_t200",
    type: "customer.subscription.updated",
    created: nowSec + 200,
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "past_due", metadata: { userId: "u_req" } } },
  });
  assert.equal(
    (await processStripeWebhookEvent({
      rawBody: pastDueT200,
      signatureHeader: sign(pastDueT200),
      webhookSecret: secret,
      liveBillingEnabled: true,
      runner: subState.runner,
      now,
    })).ok,
    true,
  );
  assert.equal(subState.subs.get("sub_wm_1")?.status, "PAST_DUE");
  assert.equal(subState.subs.get("sub_wm_1")?.lastStripeEventId, "evt_sub_t200");

  // 5. Strictly STALE event (t=150 ACTIVE) is ignored without regressing watermark
  const staleT150 = JSON.stringify({
    id: "evt_sub_t150_stale",
    type: "customer.subscription.updated",
    created: nowSec + 150,
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "active", metadata: { userId: "u_req" } } },
  });
  const staleRes = await processStripeWebhookEvent({
    rawBody: staleT150,
    signatureHeader: sign(staleT150),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: subState.runner,
    now,
  });
  assert.equal(staleRes.ok, true);
  if (staleRes.ok) assert.equal(staleRes.staleIgnored, true);
  assert.equal(subState.subs.get("sub_wm_1")?.status, "PAST_DUE");
  assert.equal(subState.subs.get("sub_wm_1")?.lastStripeEventId, "evt_sub_t200");

  // 6. Terminal CANCELLED (t=250) cannot be revived even by a strictly newer ACTIVE (t=300)
  const cancelT250 = JSON.stringify({
    id: "evt_sub_t250_cancel",
    type: "customer.subscription.deleted",
    created: nowSec + 250,
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "canceled", metadata: { userId: "u_req" } } },
  });
  assert.equal(
    (await processStripeWebhookEvent({
      rawBody: cancelT250,
      signatureHeader: sign(cancelT250),
      webhookSecret: secret,
      liveBillingEnabled: true,
      runner: subState.runner,
      now,
    })).ok,
    true,
  );
  assert.equal(subState.subs.get("sub_wm_1")?.status, "CANCELLED");

  const reviveT300 = JSON.stringify({
    id: "evt_sub_t300_revive",
    type: "customer.subscription.updated",
    created: nowSec + 300,
    livemode: false,
    data: { object: { id: "sub_wm_1", status: "active", metadata: { userId: "u_req" } } },
  });
  const reviveRes = await processStripeWebhookEvent({
    rawBody: reviveT300,
    signatureHeader: sign(reviveT300),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: subState.runner,
    now,
  });
  assert.equal(reviveRes.ok, true);
  if (reviveRes.ok) assert.equal(reviveRes.staleIgnored, true);
  assert.equal(subState.subs.get("sub_wm_1")?.status, "CANCELLED");

  // Unhandled relevant event -> 501 and NOT marked processed
  const unhandledBody = JSON.stringify({ id: "evt_unhandled", type: "invoice.payment_failed", livemode: false, data: { object: {} } });
  const unhandled = await processStripeWebhookEvent({
    rawBody: unhandledBody,
    signatureHeader: sign(unhandledBody),
    webhookSecret: secret,
    liveBillingEnabled: true,
    runner: state.runner,
    now,
  });
  assert.equal(unhandled.ok, false);
  if (!unhandled.ok) assert.equal(unhandled.statusCode, 501);
  assert.equal(state.events.has("evt_unhandled"), false);
});

test("Abuse reporting enforces private 404 indistinguishability, atomic duplicate 409, and ADMIN-only moderation", async () => {
  const cfg = loadConfig({ PLATFORM_MODE: "hosted" });
  const now = new Date("2026-12-20T18:00:00Z");
  const regularUser = {
    id: "u_reg",
    email: "reg@example.com",
    emailVerified: now,
    role: "USER" as const,
    accountTier: "FREE" as const,
    hasActiveOfficialSubscription: false,
  };
  const adminUser = { ...regularUser, id: "u_admin", email: "admin@example.com", role: "ADMIN" as const };

  const stored: AbuseReportRecord[] = [];
  const audits: ModerationAuditRecord[] = [];
  const openKeys = new Set<string>();
  const fakeImages = new Map<string, string>([["img_abuse_1", "img_0123456789abcdef0123456789abcdef.png"]]);
  const repo: AbuseReportRepository = {
    async resolveTargetProject(targetType, targetId) {
      if (targetType === "IMAGE" && fakeImages.has(targetId)) {
        return {
          targetExists: true,
          project: { id: "proj_pub", authorId: "u_other", visibility: "PUBLIC" as const, status: "OPEN" as const, invites: [] },
        };
      }
      if (targetId === "proj_pub") {
        return {
          targetExists: true,
          project: { id: "proj_pub", authorId: "u_other", visibility: "PUBLIC" as const, status: "OPEN" as const, invites: [] },
        };
      }
      if (targetId === "proj_priv") {
        return {
          targetExists: true,
          project: { id: "proj_priv", authorId: "u_other", visibility: "PRIVATE" as const, status: "OPEN" as const, invites: [] },
        };
      }
      return { targetExists: false, project: null };
    },
    async findOpenDuplicate() {
      // Deliberately return null to simulate concurrent race past pre-check into DB partial unique index!
      return null;
    },
    async createReport(data) {
      const uniqueKey = `${data.reporterId}:${data.targetType}:${data.targetId}`;
      if (openKeys.has(uniqueKey)) {
        throw new ConflictError("Unique index AbuseReport_open_reporter_target_unique violation");
      }
      openKeys.add(uniqueKey);
      const rec: AbuseReportRecord = {
        id: `rep_${stored.length + 1}`,
        ...data,
        status: "OPEN",
        reviewedById: null,
        resolutionNote: null,
        reviewedAt: null,
        createdAt: now,
      };
      stored.push(rec);
      return rec;
    },
    async listReports() {
      return [...stored];
    },
    async findById(id: string) {
      return stored.find((r) => r.id === id) ?? null;
    },
    async applyModerationAction(data) {
      const rec = stored.find((r) => r.id === data.reportId);
      if (!rec || rec.status !== "OPEN") return null;
      rec.status = data.nextStatus;
      rec.reviewedById = data.actorId;
      rec.resolutionNote = data.resolutionNote;
      rec.reviewedAt = data.reviewedAt;
      openKeys.delete(`${rec.reporterId}:${rec.targetType}:${rec.targetId}`);

      const audit: ModerationAuditRecord = {
        id: `aud_${audits.length + 1}`,
        actorId: data.actorId,
        reportId: rec.id,
        action: data.action,
        targetType: rec.targetType,
        targetId: rec.targetId,
        reason: data.resolutionNote,
        createdAt: data.reviewedAt,
      };
      audits.push(audit);
      return { report: rec, audit };
    },
  };

  // Inaccessible PRIVATE target and nonexistent target produce IDENTICAL 404 status and error text
  const privProbe = await submitAbuseReport({
    user: regularUser,
    rawBody: { targetType: "PROJECT", targetId: "proj_priv", reason: "SPAM", details: "Probing private target existence." },
    config: cfg,
    repo,
    now,
  });
  const missingProbe = await submitAbuseReport({
    user: regularUser,
    rawBody: { targetType: "PROJECT", targetId: "proj_missing", reason: "SPAM", details: "Probing missing target existence." },
    config: cfg,
    repo,
    now,
  });
  assert.equal(privProbe.ok, false);
  assert.equal(missingProbe.ok, false);
  assert.deepEqual(privProbe, missingProbe);
  if (!privProbe.ok) assert.equal(privProbe.statusCode, 404);

  // Concurrent duplicate open reports resolve cleanly to [201, 409] via DB partial unique index
  const [c1, c2] = await Promise.all([
    submitAbuseReport({
      user: regularUser,
      rawBody: { targetType: "PROJECT", targetId: "proj_pub", reason: "SPAM", details: "Duplicate concurrent report test." },
      config: cfg,
      repo,
      now,
    }),
    submitAbuseReport({
      user: regularUser,
      rawBody: { targetType: "PROJECT", targetId: "proj_pub", reason: "SPAM", details: "Duplicate concurrent report test." },
      config: cfg,
      repo,
      now,
    }),
  ]);
  assert.deepEqual([c1.statusCode, c2.statusCode].sort(), [201, 409]);

  // Moderation list & actions are strictly ADMIN-only
  assert.equal((await listAbuseReports({ user: null, repo })).statusCode, 401);
  assert.equal((await listAbuseReports({ user: regularUser, repo })).statusCode, 403);
  const adminList = await listAbuseReports({ user: adminUser, repo });
  assert.equal(adminList.ok, true);
  if (adminList.ok) assert.equal(adminList.reports.length, 1);

  assert.equal(
    (await executeAdminModerationAction({
      user: regularUser,
      reportId: "rep_1",
      rawBody: { action: "DISMISS_REPORT", resolutionNote: "Non-admin attempt" },
      repo,
      now,
    })).statusCode,
    403,
  );

  // Unimplemented/destructive policy actions (REMOVE_IMAGE, CANCEL_PROJECT, HIDE_PROJECT, SUSPEND_USER) fail closed with 501
  for (const unimplemented of ["REMOVE_IMAGE", "CANCEL_PROJECT", "HIDE_PROJECT", "SUSPEND_USER"]) {
    const res = await executeAdminModerationAction({
      user: adminUser,
      reportId: "rep_1",
      rawBody: { action: unimplemented, resolutionNote: "Testing fail-closed policy guard" },
      repo,
      now,
    });
    assert.equal(res.statusCode, 501, `${unimplemented} must fail closed with 501`);
  }

  // DISMISS_REPORT resolves rep_1, preserves report evidence, writes durable audit record, and blocks double-resolve (409)
  const dismissed = await executeAdminModerationAction({
    user: adminUser,
    reportId: "rep_1",
    rawBody: { action: "DISMISS_REPORT", resolutionNote: "Reviewed content; does not violate policy." },
    repo,
    now,
  });
  assert.equal(dismissed.ok, true);
  if (dismissed.ok) {
    assert.equal(dismissed.report.status, "REVIEWED_DISMISSED");
    assert.equal(dismissed.report.details, "Duplicate concurrent report test.");
    assert.equal(dismissed.audit.action, "DISMISS_REPORT");
    assert.equal(dismissed.audit.actorId, adminUser.id);
  }
  assert.equal(
    (await executeAdminModerationAction({
      user: adminUser,
      reportId: "rep_1",
      rawBody: { action: "DISMISS_REPORT", resolutionNote: "Double resolve attempt" },
      repo,
      now,
    })).statusCode,
    409,
  );

  // REMOVE_IMAGE on an IMAGE report also fails closed (501) and preserves both the open report and synthetic image untouched
  const imgReport = await submitAbuseReport({
    user: regularUser,
    rawBody: { targetType: "IMAGE", targetId: "img_abuse_1", reason: "CREDENTIALS_OR_PII_EXPOSURE", details: "Image exposes private PII." },
    config: cfg,
    repo,
    now,
  });
  assert.equal(imgReport.ok, true);
  const imgRepId = imgReport.ok ? imgReport.report.id : "";

  const imgModRes = await executeAdminModerationAction({
    user: adminUser,
    reportId: imgRepId,
    rawBody: { action: "REMOVE_IMAGE", resolutionNote: "Attempting destructive removal without retention." },
    repo,
    now,
  });
  assert.equal(imgModRes.statusCode, 501);
  assert.equal(fakeImages.has("img_abuse_1"), true, "Synthetic image record must remain preserved when REMOVE_IMAGE fails closed");
  assert.equal((await repo.findById(imgRepId))?.status, "OPEN", "Image report must remain OPEN after 501 fail-closed");
  assert.equal(audits.length, 1);

  // Server-side ADMIN gate on /admin/moderation page precedes any DB query
  const adminPageSrc = read("src/app/admin/moderation/page.tsx");
  const roleCheckIdx = adminPageSrc.indexOf('user.role !== "ADMIN"');
  const queryIdx = adminPageSrc.indexOf("db.abuseReport.findMany");
  assert.ok(roleCheckIdx > 0 && queryIdx > roleCheckIdx, "Admin role gate must precede report/audit queries");
});

test("Trusted proxy IP extraction, rate limiter saturation, and upload limits", async () => {
  assert.equal(parseTrustedProxyMode(undefined), "none");
  assert.throws(() => parseTrustedProxyMode("unsafe"), /Invalid TRUSTED_PROXY_MODE/);

  const spoofedHeaders = new Headers({
    "cf-connecting-ip": "198.51.100.10",
    "x-forwarded-for": "203.0.113.9, 198.51.100.20",
    "x-real-ip": "192.0.2.55",
  });
  assert.equal(extractClientIp(spoofedHeaders, "none"), "direct");
  assert.equal(extractClientIp(spoofedHeaders, "cloudflare"), "198.51.100.10");
  assert.equal(extractClientIp(new Headers({ "x-forwarded-for": "198.51.100.20" }), "cloudflare"), "unknown");
  assert.equal(extractClientIp(new Headers({ "cf-connecting-ip": "not-an-ip, 1.2.3.4" }), "cloudflare"), "unknown");
  assert.equal(extractClientIp(spoofedHeaders, "reverse-proxy"), "198.51.100.20");
  assert.equal(extractClientIp(new Headers({ "x-real-ip": "192.0.2.55" }), "reverse-proxy"), "unknown");

  // Rate limiter preserves active counters at capacity and fails closed for new keys until stale windows expire
  const limiter = new SlidingWindowRateLimiter({ maxRequests: 2, windowMs: 10_000, maxKeys: 2 });
  const t0 = 1_000_000;
  assert.equal(limiter.check("k1", t0).allowed, true);
  assert.equal(limiter.check("k1", t0 + 100).allowed, true);
  assert.equal(limiter.check("k1", t0 + 200).allowed, false);
  assert.equal(limiter.check("k2", t0 + 300).allowed, true);
  const sat = limiter.check("k3", t0 + 400);
  assert.equal(sat.allowed, false);
  assert.equal(sat.saturated, true);
  assert.ok(buildRateLimitHeaders(sat)["Retry-After"]);
  assert.equal(limiter.check("k1", t0 + 500).allowed, false);
  assert.equal(limiter.check("k3", t0 + 12_000).allowed, true);

  // Image upload returns 429 BEFORE pulling body stream
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reqcore-rl-test-"));
  try {
    const tight = new SlidingWindowRateLimiter({ maxRequests: 1, windowMs: 60_000, maxKeys: 10 });
    const now = new Date("2026-12-20T16:00:00Z");
    tight.check("img-upload:u1:direct", now.getTime());
    let pulled = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(c) {
          pulled = true;
          c.enqueue(new Uint8Array(64));
          c.close();
        },
      },
      { highWaterMark: 0 },
    );
    const req = new Request("http://127.0.0.1/api/projects/spec/images", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=----rl" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const res = await handlePostProjectImage(req, "spec", {
      config: loadConfig({ PLATFORM_MODE: "hosted", IMAGE_UPLOADS_ENABLED: "true" }),
      getUser: async () => ({
        id: "u1",
        email: "u1@example.com",
        emailVerified: now,
        role: "USER",
        accountTier: "FREE",
        hasActiveOfficialSubscription: false,
      }),
      loadProject: async () => ({
        id: "p1",
        slug: "spec",
        authorId: "u1",
        visibility: "PUBLIC",
        status: "OPEN",
        invites: [],
      }),
      repo: { async countByProject() { return 0; }, async createImage() { throw new Error("unreachable"); } },
      store: createLocalFileImageStore(tmpDir),
      rateLimiter: tight,
      now,
    });
    assert.equal(res.status, 429);
    assert.equal(pulled, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  assert.equal(
    validateAbuseReportInput({
      targetType: "PROJECT",
      targetId: "proj_1",
      reason: "SPAM",
      details: "Repeated promotional spam link with no requirements.",
    }).ok,
    true,
  );
});
