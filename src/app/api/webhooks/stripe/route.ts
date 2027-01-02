/**
 * Stripe webhook endpoint for Pro Membership subscriptions.
 *
 * Security invariants:
 * - Fails closed (503) unless hosted Pro Stripe billing is explicitly enabled AND
 *   STRIPE_SECRET_KEY + STRIPE_WEBHOOK_SECRET + STRIPE_PRO_PRICE_ID are configured.
 * - Reads raw request bytes with a strict 256 KiB cap BEFORE verification.
 * - Verifies signatures using Stripe's official SDK (`stripe.webhooks.constructEvent`)
 *   against the raw bytes (never re-serialized JSON).
 * - Deduplicates event IDs and updates subscriptions + accountTier inside one atomic
 *   PostgreSQL transaction via `createPrismaWebhookRunner(db)`.
 * - Keeps multi-party project bounty payment/refund/dispute transitions disabled
 *   (`allowBountyPayments: false`) until bounty custody/dispute policy is enabled.
 */

import {
  MAX_STRIPE_WEBHOOK_BYTES,
  processStripeWebhookEvent,
  type StripeWebhookEvent,
} from "../../../../lib/billing/stripe-webhook.ts";
import { loadConfig } from "../../../../lib/config.ts";
import { readBoundedRequestBytes } from "../../../../lib/image-storage.ts";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
} as const;

export async function POST(request: Request) {
  const config = loadConfig(process.env);
  const secretKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim() ?? "";

  if (!config.proBillingEnabled || !secretKey || !webhookSecret || !request) {
    return Response.json(
      { error: "Stripe webhooks are not enabled on this deployment." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const bounded = await readBoundedRequestBytes(request, MAX_STRIPE_WEBHOOK_BYTES);
  if (!bounded.ok) {
    return Response.json(
      { error: bounded.error },
      { status: bounded.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  const [{ default: Stripe }, { createPrismaWebhookRunner }, { db }, { loadDiscoveryTopupConfig }] = await Promise.all([
    import("stripe"),
    import("../../../../lib/billing/stripe-webhook-prisma.ts"),
    import("../../../../lib/db.ts"),
    import("../../../../lib/billing/topup-config.ts"),
  ]);

  const stripe = new Stripe(secretKey);
  const topupConfig = loadDiscoveryTopupConfig(process.env, {
    proBillingEnabled: config.proBillingEnabled,
  });
  // Support both standard secret keys (sk_live_/sk_test_) and restricted keys (rk_live_/rk_test_).
  const isLiveKey = secretKey.startsWith("sk_live_") || secretKey.startsWith("rk_live_");
  const outcome = await processStripeWebhookEvent({
    rawBody: Buffer.from(bounded.bytes),
    signatureHeader: request.headers.get("stripe-signature"),
    webhookSecret,
    liveBillingEnabled: true,
    expectedLivemode: isLiveKey,
    allowLiveMode: isLiveKey,
    allowBountyPayments: config.bountyPayoutsEnabled,
    requiredAppTag: "getreqs",
    identifyTopupIntent: async (id) => {
      const payment = await stripe.paymentIntents.retrieve(id);
      return payment.metadata.app === "getreqs" && payment.metadata.kind === "AI_DISCOVERY_TOPUP";
    },
    expectedProPriceId: process.env.STRIPE_PRO_PRICE_ID?.trim(),
    // Keep server-side top-up fulfillment active whenever STRIPE_TOPUP_UNIT_PRICE_ID
    // is configured, even while new sales are paused via AI_DISCOVERY_TOPUP_SALES_ENABLED=false.
    ...(topupConfig.fulfillmentEnabled && topupConfig.unitPriceId
      ? {
          expectedTopupUnitPriceId: topupConfig.unitPriceId,
          topupMinDollars: topupConfig.minDollars,
          topupMaxDollars: topupConfig.maxDollars,
          verifyTopupLineItems: async (sessionId: string) => {
            const list = await stripe.checkout.sessions.listLineItems(sessionId, { limit: 2 });
            return {
              hasMore: Boolean(list.has_more),
              items: list.data.map((item) => ({
                priceId: item.price?.id ?? null,
                unitAmountCents: item.price?.unit_amount ?? null,
                currency: item.price?.currency ?? item.currency ?? null,
                quantity: item.quantity ?? null,
              })),
            };
          },
        }
      : {}),
    sdkVerifyEvent: (rawBuf, sig, secret) =>
      stripe.webhooks.constructEvent(rawBuf, sig, secret) as unknown as StripeWebhookEvent,
    runner: createPrismaWebhookRunner(db),
  });

  if (!outcome.ok) {
    return Response.json(
      { error: "Stripe webhook rejected." },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return Response.json(
    {
      received: true,
      eventId: outcome.eventId,
      duplicate: outcome.duplicate,
      ...(outcome.ignoredReason ? { ignored: outcome.ignoredReason } : {}),
      ...(outcome.staleIgnored ? { staleIgnored: true } : {}),
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
