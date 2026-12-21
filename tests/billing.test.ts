import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import {
  calculatePlatformFeeCents,
  createBillingProvider,
  DisabledBillingProvider,
  MockBillingProvider,
  StripeBillingProvider,
} from "../src/lib/billing/index.ts";
import { createPrismaWebhookRunner } from "../src/lib/billing/stripe-webhook-prisma.ts";
import { computeStripeWebhookSignature, processStripeWebhookEvent } from "../src/lib/billing/stripe-webhook.ts";
import type { AccountTier, SubscriptionStatus } from "../src/lib/entitlements.ts";

describe("billing providers", () => {
  it("selects DisabledBillingProvider in self-hosted mode and blocks billing actions", async () => {
    const config = loadConfig({ PLATFORM_MODE: "self-hosted" });
    const provider = createBillingProvider(config);
    assert.ok(provider instanceof DisabledBillingProvider);
    assert.equal(provider.mode, "disabled");

    await assert.rejects(() => provider.createOfficialSubscription("u1", "a@example.com"), /disabled/i);
    await assert.rejects(
      () => provider.fundBounty({ projectId: "p1", requesterId: "u1", amountCents: 10_000 }),
      /disabled/i,
    );
  });

  it("supports end-to-end mock Official Account subscription, bounty escrow, payouts, and refunds", async () => {
    const config = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock", PLATFORM_FEE_BPS: "500" });
    const provider = createBillingProvider(config);
    assert.ok(provider instanceof MockBillingProvider);

    const sub = await provider.createOfficialSubscription("u-maya", "maya@example.com");
    assert.equal(sub.status, "ACTIVE");
    assert.ok(sub.externalSubscriptionId.startsWith("mock_sub_"));

    const funded = await provider.fundBounty({
      projectId: "proj-1",
      requesterId: "u-maya",
      amountCents: 100_000,
    });
    assert.equal(funded.status, "FUNDED");
    assert.equal(funded.platformFeeCents, 5_000);
    assert.equal(funded.totalChargeCents, 105_000);

    // Implementer without payout onboarding waits in PENDING_ONBOARDING
    const pendingPayout = await provider.releasePayout({
      bountyId: "b-1",
      projectId: "proj-1",
      solutionId: "sol-1",
      recipientId: "u-kieran",
      recipientPayoutsEnabled: false,
      amountCents: 100_000,
      currency: "usd",
    });
    assert.equal(pendingPayout.status, "PENDING_ONBOARDING");

    // Onboarded implementer receives immediate mock payout
    const paidPayout = await provider.releasePayout({
      bountyId: "b-1",
      projectId: "proj-1",
      solutionId: "sol-1",
      recipientId: "u-kieran",
      recipientPayoutsEnabled: true,
      amountCents: 100_000,
      currency: "usd",
    });
    assert.equal(paidPayout.status, "PAID");
    assert.ok(paidPayout.externalTransferId?.startsWith("mock_tr_"));

    const refund = await provider.refundBounty({
      externalPaymentIntentId: funded.externalPaymentIntentId,
      amountCents: 100_000,
    });
    assert.equal(refund.status, "REFUNDED");
    assert.equal(calculatePlatformFeeCents(25_000, 500), 1_250);
  });

  it("blocks every Stripe operation even when deployment configuration requests live billing", async () => {
    const provider = new StripeBillingProvider({
      secretKey: "synthetic-disabled-provider",
      officialPriceId: "price_synthetic_fixture",
      appUrl: "https://requirements.example",
      feeBps: 500,
      liveBillingEnabled: true,
    });

    await assert.rejects(() => provider.createOfficialSubscription("user", "user@example.com"), /LIVE_BILLING_ENABLED/);
    await assert.rejects(() => provider.cancelOfficialSubscription("sub_fixture"), /LIVE_BILLING_ENABLED/);
    await assert.rejects(
      () => provider.fundBounty({ projectId: "project", requesterId: "user", amountCents: 100 }),
      /LIVE_BILLING_ENABLED/,
    );
    await assert.rejects(
      () => provider.releasePayout({
        bountyId: "bounty",
        projectId: "project",
        solutionId: "solution",
        recipientId: "recipient",
        recipientPayoutsEnabled: true,
        recipientConnectAccountId: "acct_fixture",
        amountCents: 100,
        currency: "usd",
      }),
      /LIVE_BILLING_ENABLED/,
    );
    await assert.rejects(
      () => provider.refundBounty({ externalPaymentIntentId: "pi_fixture", amountCents: 100 }),
      /LIVE_BILLING_ENABLED/,
    );
  });
});

describe("synthetic Stripe subscription webhooks", () => {
  it("rejects live processing before claiming an event", async () => {
    const result = await processStripeWebhookEvent({
      rawBody: "",
      signatureHeader: null,
      webhookSecret: "synthetic_fixture",
      liveBillingEnabled: true,
      expectedLivemode: true,
      runner: { async runInTransaction() { assert.fail("Live webhooks must not open a transaction"); } },
    });
    assert.equal(result.statusCode, 503);
  });

  it("reconciles explicit subscription plans, retaining Pro after Official ends", async () => {
    type StoredSubscription = {
      id: string;
      userId: string;
      externalId: string;
      provider: "STRIPE";
      plan: "PRO" | "OFFICIAL";
      status: SubscriptionStatus;
      currentPeriodEnd: Date | null;
      lastStripeEventCreatedAt: Date;
      lastStripeEventId: string;
    };
    const subscriptions = new Map<string, StoredSubscription>();
    const userId = "user-fixture";
    let accountTier: AccountTier = "FREE";
    const transactionClient = {
      async $queryRaw(query: TemplateStringsArray, value: string) {
        const statement = query.join("?");
        if (statement.includes('INSERT INTO "StripeWebhookEvent"')) return [{ id: value }];
        if (statement.includes('FROM "Subscription"')) {
          const record = subscriptions.get(value);
          return record ? [record] : [];
        }
        if (statement.includes('FROM "User"')) return value === userId ? [{ id: userId }] : [];
        assert.fail(`Unexpected synthetic SQL: ${statement}`);
      },
      subscription: {
        async create({ data }: { data: Omit<StoredSubscription, "id"> }) {
          assert.equal(subscriptions.has(data.externalId), false);
          subscriptions.set(data.externalId, { ...data, id: data.externalId });
        },
        async update({ where, data }: { where: { id: string }; data: Partial<StoredSubscription> }) {
          const existing = subscriptions.get(where.id);
          assert.ok(existing);
          subscriptions.set(where.id, { ...existing, ...data });
        },
        async findMany({ where }: { where: { userId: string; status: SubscriptionStatus } }) {
          return [...subscriptions.values()].filter((sub) => sub.userId === where.userId && sub.status === where.status);
        },
      },
      user: {
        async update({ data }: { data: { accountTier: AccountTier } }) {
          accountTier = data.accountTier;
        },
      },
      stripeWebhookEvent: { async update() {} },
    };
    const fakePrisma = {
      async $transaction<T>(run: (client: typeof transactionClient) => Promise<T>) {
        return run(transactionClient);
      },
    } as unknown as Parameters<typeof createPrismaWebhookRunner>[0];
    const runner = createPrismaWebhookRunner(fakePrisma);
    const now = new Date("2026-12-19T12:00:00Z");
    const nowSeconds = now.getTime() / 1000;
    const webhookSecret = "synthetic_fixture";
    let eventCount = 0;

    function deliver(type: string, object: Record<string, unknown>) {
      eventCount += 1;
      const rawBody = JSON.stringify({
        id: `evt_fixture_${eventCount}`,
        type,
        created: nowSeconds - 60 + eventCount,
        livemode: false,
        data: { object },
      });
      const signature = computeStripeWebhookSignature(rawBody, nowSeconds, webhookSecret);
      return processStripeWebhookEvent({
        rawBody,
        signatureHeader: `t=${nowSeconds},v1=${signature}`,
        webhookSecret,
        liveBillingEnabled: true,
        runner,
        now,
      });
    }

    const checkout = { mode: "subscription", subscription: "sub_official_fixture", payment_status: "paid" };
    const proUpdate = { id: "sub_pro_fixture", status: "active", current_period_end: nowSeconds + 60 };
    assert.equal((await deliver("checkout.session.completed", { ...checkout, metadata: { userId } })).statusCode, 400);
    assert.equal((await deliver("checkout.session.completed", {
      ...checkout,
      metadata: { userId, tier: "unknown" },
    })).statusCode, 400);
    assert.equal(subscriptions.size, 0);

    assert.equal((await deliver("customer.subscription.updated", {
      ...proUpdate,
      metadata: { userId, tier: "PRO" },
    })).statusCode, 200);
    assert.equal(accountTier, "PRO");
    assert.equal((await deliver("customer.subscription.updated", {
      ...proUpdate,
      metadata: { userId, tier: "OFFICIAL" },
    })).statusCode, 400);
    assert.equal(subscriptions.get(proUpdate.id)?.plan, "PRO");

    assert.equal((await deliver("checkout.session.completed", {
      ...checkout,
      metadata: { userId, tier: "OFFICIAL" },
    })).statusCode, 200);
    assert.equal(accountTier, "OFFICIAL");
    assert.equal((await deliver("customer.subscription.updated", {
      id: checkout.subscription,
      status: "active",
      current_period_end: nowSeconds,
    })).statusCode, 200);
    assert.equal(accountTier, "PRO");
    assert.equal((await deliver("customer.subscription.deleted", { id: checkout.subscription })).statusCode, 200);
    assert.equal(accountTier, "PRO");
    assert.equal((await deliver("customer.subscription.deleted", { id: proUpdate.id })).statusCode, 200);
    assert.equal(accountTier, "FREE");
  });
});
