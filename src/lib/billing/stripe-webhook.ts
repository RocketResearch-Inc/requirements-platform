/**
 * Durable transactional Stripe webhook verification, atomic deduplication,
 * strict payment-binding verification, and out-of-order state-transition guards.
 *
 * The hosted HTTP endpoint accepts tagged Pro lifecycle events. It never
 * treats a Checkout completion as evidence that a membership is active.
 * Generic reward operations remain separate from the hosted Pro path.
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import type { SubscriptionPlanType, SubscriptionStatus } from "../entitlements.ts";

export const MAX_STRIPE_WEBHOOK_BYTES = 256 * 1024;

export interface ParsedStripeSignature {
  timestampSeconds: number;
  v1Signatures: string[];
}

export interface VerifyStripeSignatureOptions {
  nowSeconds?: number;
  toleranceSeconds?: number;
}

export type VerifyStripeSignatureResult =
  | { ok: true; timestampSeconds: number }
  | { ok: false; statusCode: 400 | 401; error: string };

export interface StripeWebhookEvent {
  id: string;
  type: string;
  created?: number;
  livemode?: boolean;
  data?: {
    object?: Record<string, unknown>;
  };
}

export type WebhookClaimOutcome = "CLAIMED" | "ALREADY_PROCESSED" | "IN_FLIGHT";

export interface SubscriptionTransitionInput {
  userId?: string;
  stripeCustomerId?: string;
  externalSubscriptionId: string;
  plan?: SubscriptionPlanType;
  status: SubscriptionStatus;
  requireLinkedCustomer?: boolean;
  currentPeriodEnd?: Date | null;
  stripeEventId: string;
  eventCreatedAt: Date;
  processedAt: Date;
}

export type WatermarkDecision =
  | { action: "APPLY" }
  | { action: "IGNORE_STALE"; reason: "stale_out_of_order_event" | "terminal_cancelled_subscription" }
  | { action: "FAIL_CLOSED_AMBIGUOUS"; reason: "ambiguous_equal_timestamp" };

/**
 * Interim subscription event ordering guard using durable watermark columns
 * (`lastStripeEventCreatedAt`, `lastStripeEventId`).
 *
 * - Strictly older `event.created` -> IGNORE_STALE (no state regression).
 * - Equal `event.created` from a DIFFERENT `stripeEventId` -> FAIL_CLOSED_AMBIGUOUS (409 rollback;
 *   refuses to invent an order when two distinct Stripe events share the same 1-second timestamp).
 * - Terminal `CANCELLED` subscription -> IGNORE_STALE for any non-cancellation event.
 * - Strictly newer `event.created` -> APPLY and advance watermark atomically in the same DB tx.
 *
 * NOTE: This is an interim safeguard, NOT proof of authoritative Stripe reconciliation.
 * Resolving ambiguous equal-timestamp events authoritatively requires querying Stripe's API
 * (`stripe.subscriptions.retrieve`) once live integration is approved.
 */
export function evaluateSubscriptionWatermark(params: {
  existing: {
    status: "ACTIVE" | "PAST_DUE" | "CANCELLED" | string;
    lastStripeEventCreatedAt: Date | null;
    lastStripeEventId: string | null;
  } | null;
  incomingStatus: "ACTIVE" | "PAST_DUE" | "CANCELLED";
  incomingEventCreatedAt: Date;
  incomingStripeEventId: string;
}): WatermarkDecision {
  const { existing, incomingStatus, incomingEventCreatedAt, incomingStripeEventId } = params;
  if (!existing) {
    return { action: "APPLY" };
  }

  if (existing.lastStripeEventCreatedAt) {
    const incomingMs = incomingEventCreatedAt.getTime();
    const watermarkMs = existing.lastStripeEventCreatedAt.getTime();
    if (incomingMs < watermarkMs) {
      return { action: "IGNORE_STALE", reason: "stale_out_of_order_event" };
    }
    if (incomingMs === watermarkMs && existing.lastStripeEventId !== incomingStripeEventId) {
      return { action: "FAIL_CLOSED_AMBIGUOUS", reason: "ambiguous_equal_timestamp" };
    }
  }

  if (existing.status === "CANCELLED" && incomingStatus !== "CANCELLED") {
    return { action: "IGNORE_STALE", reason: "terminal_cancelled_subscription" };
  }

  return { action: "APPLY" };
}

export interface RewardFundedTransitionInput {
  projectId: string;
  requesterId: string;
  checkoutSessionId: string;
  externalPaymentIntentId: string;
  amountTotalCents: number;
  currency: string;
  fundedAt: Date;
}

export interface RewardRefundTransitionInput {
  externalPaymentIntentId: string;
  amountRefundedCents: number;
  amountCapturedCents: number;
  currency: string;
}

export interface RewardDisputeTransitionInput {
  externalPaymentIntentId: string;
  amountDisputedCents: number;
  currency: string;
}

export interface DiscoveryTopupGrantedInput {
  userId: string;
  stripeCustomerId: string;
  checkoutSessionId: string;
  externalPaymentIntentId: string;
  amountCents: number;
  currency: string;
  creditsGranted: number;
  grantedAt: Date;
}

export interface DiscoveryTopupRefundInput {
  externalPaymentIntentId: string;
  amountRefundedCents: number;
  amountCapturedCents: number;
  currency: string;
}

export interface DiscoveryTopupDisputeInput {
  resolution?: "won" | "lost";
  externalPaymentIntentId: string;
  amountDisputedCents: number;
  currency: string;
}

export interface VerifiedTopupLineItem {
  priceId: string | null;
  unitAmountCents: number | null;
  currency: string | null;
  quantity: number | null;
}

export type VerifyTopupCheckoutLineItems = (
  checkoutSessionId: string,
) => Promise<{ hasMore: boolean; items: VerifiedTopupLineItem[] }>;

export interface StripeWebhookTransactionContext {
  claimEvent(event: {
    stripeEventId: string;
    eventType: string;
    livemode: boolean;
  }): Promise<WebhookClaimOutcome>;
  markProcessed(stripeEventId: string, processedAt: Date): Promise<void>;
  applySubscriptionState(input: SubscriptionTransitionInput): Promise<{ applied: boolean; reason?: string }>;
  applyRewardFunded(input: RewardFundedTransitionInput): Promise<void>;
  applyRewardRefunded(input: RewardRefundTransitionInput): Promise<void>;
  applyRewardDisputed(input: RewardDisputeTransitionInput): Promise<void>;
  applyDiscoveryTopupGranted?(input: DiscoveryTopupGrantedInput): Promise<{ applied: boolean }>;
  applyDiscoveryTopupRefunded?(input: DiscoveryTopupRefundInput): Promise<{ matched: boolean }>;
  applyDiscoveryTopupDisputed?(input: DiscoveryTopupDisputeInput): Promise<{ matched: boolean }>;
}

export interface TransactionalWebhookRunner {
  runInTransaction<T>(fn: (tx: StripeWebhookTransactionContext) => Promise<T>): Promise<T>;
  recordFailure?(event: {
    stripeEventId: string;
    eventType: string;
    livemode: boolean;
    errorMessage: string;
  }): Promise<void>;
}

export type ProcessStripeWebhookOutcome =
  | {
      ok: true;
      statusCode: 200;
      duplicate: boolean;
      staleIgnored?: boolean;
      ignoredReason?: string;
      eventId: string;
      eventType: string;
      handled: boolean;
    }
  | { ok: false; statusCode: 400 | 401 | 409 | 413 | 500 | 501 | 503; retryable?: boolean; error: string };

export class WebhookBindingError extends Error {
  readonly statusCode: 400 | 409 | 501;
  constructor(statusCode: 400 | 409 | 501, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

class RollbackSentinelError extends Error {
  readonly outcome: Extract<ProcessStripeWebhookOutcome, { ok: false }>;
  constructor(outcome: Extract<ProcessStripeWebhookOutcome, { ok: false }>) {
    super(outcome.error);
    this.outcome = outcome;
  }
}

export function parseStripeSignatureHeader(header: string | null | undefined): ParsedStripeSignature | null {
  if (!header || !header.trim()) return null;
  let timestampSeconds: number | null = null;
  const v1Signatures: string[] = [];

  for (const part of header.split(",")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key === "t" && /^\d+$/.test(val)) {
      timestampSeconds = Number.parseInt(val, 10);
    } else if (key === "v1" && /^[a-f0-9]{64}$/i.test(val)) {
      v1Signatures.push(val.toLowerCase());
    }
  }

  if (timestampSeconds === null || v1Signatures.length === 0) {
    return null;
  }
  return { timestampSeconds, v1Signatures };
}

export function computeStripeWebhookSignature(
  rawBody: string | Uint8Array | Buffer,
  timestampSeconds: number,
  webhookSecret: string,
): string {
  const bodyBuf = typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : Buffer.from(rawBody);
  const prefixBuf = Buffer.from(`${timestampSeconds}.`, "utf8");
  return createHmac("sha256", webhookSecret)
    .update(Buffer.concat([prefixBuf, bodyBuf]))
    .digest("hex");
}

export function verifyStripeWebhookSignature(
  rawBody: string | Uint8Array | Buffer,
  signatureHeader: string | null | undefined,
  webhookSecret: string,
  options: VerifyStripeSignatureOptions = {},
): VerifyStripeSignatureResult {
  if (!webhookSecret || !webhookSecret.trim()) {
    return { ok: false, statusCode: 401, error: "Stripe webhook secret is not configured." };
  }

  const parsed = parseStripeSignatureHeader(signatureHeader);
  if (!parsed) {
    return { ok: false, statusCode: 400, error: "Missing or malformed Stripe-Signature header." };
  }

  const nowSeconds = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const toleranceSeconds = options.toleranceSeconds ?? 300;
  if (Math.abs(nowSeconds - parsed.timestampSeconds) > toleranceSeconds) {
    return { ok: false, statusCode: 401, error: "Stripe webhook timestamp is outside the allowed replay window." };
  }

  const expectedHex = computeStripeWebhookSignature(rawBody, parsed.timestampSeconds, webhookSecret);
  const expectedBuf = Buffer.from(expectedHex, "hex");

  const matched = parsed.v1Signatures.some((sigHex) => {
    const candidate = Buffer.from(sigHex, "hex");
    return candidate.length === expectedBuf.length && timingSafeEqual(candidate, expectedBuf);
  });

  if (!matched) {
    return { ok: false, statusCode: 401, error: "Invalid Stripe webhook signature." };
  }

  return { ok: true, timestampSeconds: parsed.timestampSeconds };
}

function asRecord(val: unknown): Record<string, unknown> | null {
  return val && typeof val === "object" && !Array.isArray(val) ? (val as Record<string, unknown>) : null;
}

function asNonEmptyString(val: unknown): string | null {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : null;
}

function asPositiveInt(val: unknown): number | null {
  return typeof val === "number" && Number.isInteger(val) && val > 0 ? val : null;
}

function readSubscriptionPlan(metadata: Record<string, unknown> | null): SubscriptionPlanType | undefined {
  const tier = metadata?.tier;
  if (tier === undefined || tier === "OFFICIAL" || tier === "PRO") return tier;
  throw new WebhookBindingError(400, "Stripe subscription metadata has an unrecognized tier.");
}

function mapStripeSubscriptionStatus(raw: string): "ACTIVE" | "PAST_DUE" | "CANCELLED" | null {
  if (raw === "active" || raw === "trialing") return "ACTIVE";
  if (raw === "past_due" || raw === "unpaid" || raw === "incomplete") return "PAST_DUE";
  if (raw === "canceled" || raw === "incomplete_expired") return "CANCELLED";
  return null;
}

async function dispatchEventWithinTransaction(
  event: StripeWebhookEvent,
  tx: StripeWebhookTransactionContext,
  now: Date,
  options: {
    allowBountyPayments: boolean;
    proOnly?: boolean;
    expectedProPriceId?: string;
    expectedTopupUnitPriceId?: string;
    topupMinDollars?: number;
    topupMaxDollars?: number;
    verifiedLines?: Awaited<ReturnType<VerifyTopupCheckoutLineItems>>;
  } = { allowBountyPayments: true },
): Promise<{ ok: true; staleIgnored?: boolean; ignoredReason?: string } | { ok: false; statusCode: 400 | 409 | 501; error: string }> {
  const obj = asRecord(event.data?.object);
  if (!obj) {
    return { ok: false, statusCode: 400, error: `Stripe event "${event.type}" is missing data.object.` };
  }
  const eventCreatedUnix =
    typeof event.created === "number" && Number.isInteger(event.created) && event.created > 0
      ? event.created
      : null;

  try {
    if (event.type === "checkout.session.completed") {
      const mode = asNonEmptyString(obj.mode);
      const meta = asRecord(obj.metadata);

      if (mode === "subscription") {
        // Hosted Pro is reconciled from subscription lifecycle events. Completing a
        // session alone proves neither settlement nor an entitlement period.
        if (options.proOnly) return { ok: true };
        if (eventCreatedUnix === null) {
          return {
            ok: false,
            statusCode: 400,
            error: "checkout.session.completed (subscription) requires a valid integer event.created timestamp.",
          };
        }
        const userId = asNonEmptyString(meta?.userId);
        const externalSubscriptionId = asNonEmptyString(obj.subscription);
        const stripeCustomerId = asNonEmptyString(obj.customer) ?? undefined;
        if (!userId || !externalSubscriptionId) {
          return {
            ok: false,
            statusCode: 400,
            error: "checkout.session.completed (subscription) missing metadata.userId or subscription id.",
          };
        }
        const subResult = await tx.applySubscriptionState({
          userId,
          stripeCustomerId,
          externalSubscriptionId,
          plan: readSubscriptionPlan(meta),
          status: "ACTIVE",
          stripeEventId: event.id,
          eventCreatedAt: new Date(eventCreatedUnix * 1000),
          processedAt: now,
        });
        return { ok: true, staleIgnored: !subResult.applied };
      }

      if (mode === "payment") {
        const paymentKind = asNonEmptyString(meta?.kind);
        if (paymentKind === "AI_DISCOVERY_TOPUP") {
          if (!options.expectedTopupUnitPriceId || !tx.applyDiscoveryTopupGranted) {
            return {
              ok: false,
              statusCode: 501,
              error: "Discovery credit top-up webhooks are disabled on this deployment.",
            };
          }
          const paymentStatus = asNonEmptyString(obj.payment_status);
          if (paymentStatus !== "paid") {
            return {
              ok: false,
              statusCode: 501,
              error: `checkout.session.completed payment_status="${paymentStatus ?? "unknown"}" is not settled paid; not granting credits.`,
            };
          }
          const userId = asNonEmptyString(meta?.userId);
          const stripeCustomerId = asNonEmptyString(obj.customer);
          const checkoutSessionId = asNonEmptyString(obj.id);
          const externalPaymentIntentId = asNonEmptyString(obj.payment_intent);
          const amountSubtotalCents = asPositiveInt(obj.amount_subtotal);
          const total = asPositiveInt(obj.amount_total);
          const currency = asNonEmptyString(obj.currency)?.toLowerCase() ?? null;
          const minDollars = Math.max(5, options.topupMinDollars ?? 5);
          const maxDollars = Math.min(100, options.topupMaxDollars ?? 100);
          const quotedRate = asNonEmptyString(meta?.creditsPerDollar);
          const creditsPerDollar = quotedRate && /^([1-9][0-9]?|100)$/.test(quotedRate) ? Number(quotedRate) : null;

          if (
            !userId ||
            !stripeCustomerId ||
            !checkoutSessionId ||
            !externalPaymentIntentId ||
            amountSubtotalCents === null || total === null || total < amountSubtotalCents || !creditsPerDollar ||
            currency !== "usd"
          ) {
            return {
              ok: false,
              statusCode: 400,
              error:
                "checkout.session.completed (topup) missing required binding fields (userId, customer, id, payment_intent, amount, usd currency).",
            };
          }
          if (
            amountSubtotalCents % 100 !== 0 ||
            amountSubtotalCents < minDollars * 100 ||
            amountSubtotalCents > maxDollars * 100
          ) {
            return {
              ok: false,
              statusCode: 400,
              error: `Top-up amount (${amountSubtotalCents} cents) is outside allowed whole-dollar bounds ($${minDollars}-$${maxDollars}).`,
            };
          }
          const dollars = amountSubtotalCents / 100;
          if (!options.verifiedLines) {
            return { ok: false, statusCode: 501, error: "Top-up price verification is required." };
          }
          {
            const lineItems = options.verifiedLines;
            const item = lineItems.items.length === 1 ? lineItems.items[0] : null;
            if (
              lineItems.hasMore ||
              !item ||
              item.priceId !== options.expectedTopupUnitPriceId ||
              item.unitAmountCents !== 100 ||
              item.currency?.toLowerCase() !== "usd" ||
              item.quantity !== dollars
            ) {
              return {
                ok: false,
                statusCode: 400,
                error: "Top-up checkout line items did not match the configured $1 unit price and quantity.",
              };
            }
          }

          await tx.applyDiscoveryTopupGranted({
            userId,
            stripeCustomerId,
            checkoutSessionId,
            externalPaymentIntentId,
            amountCents: amountSubtotalCents,
            currency,
            creditsGranted: dollars * creditsPerDollar,
            grantedAt: now,
          });
          return { ok: true };
        }

        if (!options.allowBountyPayments) {
          return {
            ok: false,
            statusCode: 501,
            error: "Paid project reward webhooks are disabled until bounty payout policy is enabled.",
          };
        }
        const paymentStatus = asNonEmptyString(obj.payment_status);
        if (paymentStatus !== "paid") {
          return {
            ok: false,
            statusCode: 501,
            error: `checkout.session.completed payment_status="${paymentStatus ?? "unknown"}" is not settled paid; not marking funded.`,
          };
        }
        const projectId = asNonEmptyString(meta?.projectId);
        const requesterId = asNonEmptyString(meta?.requesterId);
        const checkoutSessionId = asNonEmptyString(obj.id);
        const externalPaymentIntentId = asNonEmptyString(obj.payment_intent);
        const amountTotalCents = asPositiveInt(obj.amount_total);
        const currency = asNonEmptyString(obj.currency)?.toLowerCase() ?? null;

        if (
          !projectId ||
          !requesterId ||
          !checkoutSessionId ||
          !externalPaymentIntentId ||
          amountTotalCents === null ||
          !currency
        ) {
          return {
            ok: false,
            statusCode: 400,
            error:
              "checkout.session.completed (payment) missing required binding fields (projectId, requesterId, id, payment_intent, amount_total, currency).",
          };
        }
        await tx.applyRewardFunded({
          projectId,
          requesterId,
          checkoutSessionId,
          externalPaymentIntentId,
          amountTotalCents,
          currency,
          fundedAt: now,
        });
        return { ok: true };
      }

      return {
        ok: false,
        statusCode: 501,
        error: `Unsupported checkout.session.completed mode "${mode ?? "unknown"}".`,
      };
    }

    if (
      event.type === "customer.subscription.created" ||
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      if (eventCreatedUnix === null) {
        return {
          ok: false,
          statusCode: 400,
          error: `${event.type} requires a valid integer event.created timestamp for ordering safety.`,
        };
      }
      const externalSubscriptionId = asNonEmptyString(obj.id);
      const rawStatus =
        event.type === "customer.subscription.deleted" ? "canceled" : asNonEmptyString(obj.status);
      let mappedStatus = rawStatus ? mapStripeSubscriptionStatus(rawStatus) : null;
      if (options.proOnly && (rawStatus === "trialing" || rawStatus === "paused")) mappedStatus = "PAST_DUE";
      if (!externalSubscriptionId || !mappedStatus) {
        return {
          ok: false,
          statusCode: 400,
          error: `${event.type} missing subscription id or recognized status.`,
        };
      }
      const meta = asRecord(obj.metadata);
      let periodEndUnix = typeof obj.current_period_end === "number" ? obj.current_period_end : null;
      if (options.proOnly) {
        if (meta?.tier !== "PRO" || !asNonEmptyString(meta?.userId) || !asNonEmptyString(obj.customer)) {
          return { ok: false, statusCode: 400, error: "Missing Pro subscription binding." };
        }
        // Revocation must still work for a canceled or expired product.
        if (mappedStatus === "ACTIVE") {
          const items = asRecord(obj.items);
          const rows = items?.data;
          const item = Array.isArray(rows) && rows.length === 1 ? asRecord(rows[0]) : null;
          const price = asRecord(item?.price);
          const end = asPositiveInt(item?.current_period_end);
          if (!options.expectedProPriceId || items?.has_more !== false || !item ||
              price?.id !== options.expectedProPriceId || item.quantity !== 1 ||
              end === null || end > 8640000000000 || end * 1000 <= now.getTime()) {
            return { ok: false, statusCode: 400, error: "Invalid Pro item, price or billing period." };
          }
          periodEndUnix = end;
        } else {
          periodEndUnix = null;
        }
      }
      const stripeCustomerId = asNonEmptyString(obj.customer) ?? undefined;
      const subResult = await tx.applySubscriptionState({
        userId: asNonEmptyString(meta?.userId) ?? undefined,
        stripeCustomerId,
        externalSubscriptionId,
        plan: readSubscriptionPlan(meta),
        status: mappedStatus,
        ...(options.proOnly ? { requireLinkedCustomer: true } : {}),
        currentPeriodEnd: periodEndUnix ? new Date(periodEndUnix * 1000) : undefined,
        stripeEventId: event.id,
        eventCreatedAt: new Date(eventCreatedUnix * 1000),
        processedAt: now,
      });
      return { ok: true, staleIgnored: !subResult.applied };
    }

    if (event.type === "charge.refunded") {
      const paymentIntentId = asNonEmptyString(obj.payment_intent);
      const amountRefundedCents = asPositiveInt(obj.amount_refunded);
      const amountCapturedCents = asPositiveInt(obj.amount_captured ?? obj.amount);
      const currency = asNonEmptyString(obj.currency)?.toLowerCase() ?? null;
      const meta = asRecord(obj.metadata);
      const isTopupMeta = asNonEmptyString(meta?.kind) === "AI_DISCOVERY_TOPUP";

      if (
        (isTopupMeta || !options.allowBountyPayments) &&
        tx.applyDiscoveryTopupRefunded
      ) {
        if (!paymentIntentId || amountRefundedCents === null || amountCapturedCents === null || !currency) {
          return {
            ok: false,
            statusCode: 400,
            error: "charge.refunded missing required payment_intent, amount_refunded, amount, or currency.",
          };
        }
        const topupRes = await tx.applyDiscoveryTopupRefunded({
          externalPaymentIntentId: paymentIntentId,
          amountRefundedCents,
          amountCapturedCents,
          currency,
        });
        if (topupRes.matched) return { ok: true };
        if (isTopupMeta) {
          // A tagged refund can arrive before checkout.session.completed; ask Stripe to retry.
          return {
            ok: false,
            statusCode: 409,
            error: `Awaiting discovery credit purchase for refunded payment_intent "${paymentIntentId}".`,
          };
        }
      }

      if (!options.allowBountyPayments) {
        return {
          ok: false,
          statusCode: 501,
          error: "Reward refund webhooks are disabled while paid project rewards are off.",
        };
      }
      if (!paymentIntentId || amountRefundedCents === null || amountCapturedCents === null || !currency) {
        return {
          ok: false,
          statusCode: 400,
          error: "charge.refunded missing required payment_intent, amount_refunded, amount, or currency.",
        };
      }
      // Fail closed on partial refunds until partial-refund fee/payout policy is defined.
      if (amountRefundedCents < amountCapturedCents) {
        return {
          ok: false,
          statusCode: 501,
          error: `Partial refund (${amountRefundedCents}/${amountCapturedCents} ${currency}) is not yet supported; policy pending.`,
        };
      }
      await tx.applyRewardRefunded({
        externalPaymentIntentId: paymentIntentId,
        amountRefundedCents,
        amountCapturedCents,
        currency,
      });
      return { ok: true };
    }

    if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") {
      const paymentIntentId = asNonEmptyString(obj.payment_intent);
      const amountDisputedCents = asPositiveInt(obj.amount);
      const currency = asNonEmptyString(obj.currency)?.toLowerCase() ?? null;
      const meta = asRecord(obj.metadata);
      const isTopupMeta = asNonEmptyString(meta?.kind) === "AI_DISCOVERY_TOPUP";
      const missingAppTag = !asNonEmptyString(meta?.app);

      if (
        (isTopupMeta || !options.allowBountyPayments) &&
        tx.applyDiscoveryTopupDisputed
      ) {
        if (!paymentIntentId || amountDisputedCents === null || !currency) {
          return {
            ok: false,
            statusCode: 400,
            error: "charge.dispute.created missing required payment_intent, amount, or currency.",
          };
        }
        const resolution = event.type === "charge.dispute.closed" ? asNonEmptyString(obj.status) : null;
        if (event.type === "charge.dispute.closed" && resolution !== "won" && resolution !== "lost" && resolution !== "warning_closed") {
          return { ok: false, statusCode: 400, error: "Unknown dispute outcome." };
        }
        const topupRes = await tx.applyDiscoveryTopupDisputed({
          ...(resolution ? { resolution: resolution === "lost" ? "lost" as const : "won" as const } : {}),
          externalPaymentIntentId: paymentIntentId,
          amountDisputedCents,
          currency,
        });
        if (topupRes.matched) return { ok: true };
        if (isTopupMeta) {
          // A tagged dispute can arrive before checkout.session.completed; ask Stripe to retry.
          return {
            ok: false,
            statusCode: 409,
            error: `Awaiting discovery credit purchase for disputed payment_intent "${paymentIntentId}".`,
          };
        }
        if (options.proOnly && missingAppTag) {
          // An identified top-up dispute can arrive before fulfillment. Retry after the grant.
          return { ok: false, statusCode: 409, error: "Awaiting discovery credit purchase." };
        }

      }

      if (!options.allowBountyPayments || event.type === "charge.dispute.closed") {
        return {
          ok: false,
          statusCode: 501,
          error: "Reward dispute webhooks are disabled while paid project rewards are off.",
        };
      }
      if (!paymentIntentId || amountDisputedCents === null || !currency) {
        return {
          ok: false,
          statusCode: 400,
          error: "charge.dispute.created missing required payment_intent, amount, or currency.",
        };
      }
      await tx.applyRewardDisputed({
        externalPaymentIntentId: paymentIntentId,
        amountDisputedCents,
        currency,
      });
      return { ok: true };
    }

    return {
      ok: false,
      statusCode: 501,
      error: `Unhandled Stripe webhook event type "${event.type}"; rolled back and not marked processed.`,
    };
  } catch (err) {
    if (err instanceof WebhookBindingError) {
      return { ok: false, statusCode: err.statusCode, error: err.message };
    }
    throw err;
  }
}

export async function processStripeWebhookEvent(params: {
  rawBody: Uint8Array | Buffer | string;
  signatureHeader: string | null | undefined;
  webhookSecret: string | undefined;
  liveBillingEnabled: boolean;
  /** Expected Stripe event livemode (false for test mode, true for sk_live_). */
  expectedLivemode?: boolean;
  /** Must be explicitly set true by the live HTTP route when sk_live_ is configured. */
  allowLiveMode?: boolean;
  /** Defaults to true for synthetic tests; live Pro-only route sets false to keep paid bounties gated off. */
  allowBountyPayments?: boolean;
  /**
   * When sharing one Stripe account across products (e.g. Compair + GetReqs),
   * set `requiredAppTag: "getreqs"` so events from sibling products are safely
   * acknowledged (`200`) and ignored without mutating GetReqs or triggering retries.
   */
  requiredAppTag?: string;
  expectedProPriceId?: string;
  expectedTopupUnitPriceId?: string;
  identifyTopupIntent?: (id: string) => Promise<boolean>;
  topupMinDollars?: number;
  topupMaxDollars?: number;
  verifyTopupLineItems?: VerifyTopupCheckoutLineItems;
  /** Optional SDK signature verifier (e.g. stripe.webhooks.constructEvent) for live HTTP parity. */
  sdkVerifyEvent?: (rawBody: Buffer, signatureHeader: string, secret: string) => StripeWebhookEvent;
  runner: TransactionalWebhookRunner;
  now?: Date;
  toleranceSeconds?: number;
}): Promise<ProcessStripeWebhookOutcome> {
  if (!params.liveBillingEnabled || (params.expectedLivemode === true && params.allowLiveMode !== true)) {
    return {
      ok: false,
      statusCode: 503,
      error: "Live Stripe webhooks are disabled. Only explicitly enabled test-mode processing is available.",
    };
  }
  const secret = params.webhookSecret?.trim() ?? "";
  if (!secret) {
    return {
      ok: false,
      statusCode: 503,
      error: "Stripe webhook endpoint is not configured (missing STRIPE_WEBHOOK_SECRET).",
    };
  }

  const bodyBuf =
    typeof params.rawBody === "string"
      ? Buffer.from(params.rawBody, "utf8")
      : Buffer.from(params.rawBody);

  if (bodyBuf.byteLength > MAX_STRIPE_WEBHOOK_BYTES) {
    return {
      ok: false,
      statusCode: 413,
      error: `Stripe webhook payload exceeds ${MAX_STRIPE_WEBHOOK_BYTES} bytes.`,
    };
  }

  const now = params.now ?? new Date();
  let event: StripeWebhookEvent;
  if (params.sdkVerifyEvent) {
    const sig = params.signatureHeader?.trim();
    if (!sig) {
      return { ok: false, statusCode: 400, error: "Missing or malformed Stripe-Signature header." };
    }
    try {
      event = params.sdkVerifyEvent(bodyBuf, sig, secret);
    } catch {
      const msg = "Invalid Stripe webhook signature.";
      return { ok: false, statusCode: 401, error: msg };
    }
    if (!event || typeof event.id !== "string" || !event.id.trim() || typeof event.type !== "string") {
      return { ok: false, statusCode: 400, error: "Stripe webhook payload missing required id or type." };
    }
  } else {
    const nowSeconds = Math.floor(now.getTime() / 1000);
    const verified = verifyStripeWebhookSignature(bodyBuf, params.signatureHeader, secret, {
      nowSeconds,
      toleranceSeconds: params.toleranceSeconds,
    });
    if (!verified.ok) {
      return verified;
    }

    try {
      const parsed = JSON.parse(bodyBuf.toString("utf8")) as Partial<StripeWebhookEvent>;
      if (!parsed || typeof parsed.id !== "string" || !parsed.id.trim() || typeof parsed.type !== "string") {
        return { ok: false, statusCode: 400, error: "Stripe webhook payload missing required id or type." };
      }
      event = parsed as StripeWebhookEvent;
    } catch {
      return { ok: false, statusCode: 400, error: "Malformed JSON in Stripe webhook body." };
    }
  }

  const expectedLivemode = params.expectedLivemode ?? false;
  if (Boolean(event.livemode) !== expectedLivemode) {
    return {
      ok: false,
      statusCode: 400,
      error: `Stripe event livemode (${Boolean(event.livemode)}) does not match expected mode (${expectedLivemode}).`,
    };
  }

  if (params.requiredAppTag) {
    const obj = asRecord(event.data?.object);
    const meta = asRecord(obj?.metadata);
    const appTag = asNonEmptyString(meta?.app);
    // Disputes may omit Charge.metadata. Continue reconciling purchases after sales stop.
    const allowUntaggedTopupDispute =
      (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed") &&
      !appTag && params.requiredAppTag === "getreqs" && params.allowBountyPayments === false;
    if (appTag !== params.requiredAppTag && !allowUntaggedTopupDispute) {
      return {
        ok: true,
        statusCode: 200,
        duplicate: false,
        ignoredReason: "other_app",
        eventId: event.id,
        eventType: event.type,
        handled: false,
      };
    }
  }

  // Verify with Stripe outside the DB transaction. A network delay must never
  // hold the event claim or a connection from the small web pool.
  const object = asRecord(event.data?.object);
  const metadata = asRecord(object?.metadata);
  let verifiedLines: Awaited<ReturnType<VerifyTopupCheckoutLineItems>> | undefined;
  if (event.type === "checkout.session.completed" && object?.mode === "payment" &&
      object.payment_status === "paid" && metadata?.kind === "AI_DISCOVERY_TOPUP" &&
      params.expectedTopupUnitPriceId && params.verifyTopupLineItems && asNonEmptyString(object.id)) {
    try {
      verifiedLines = await params.verifyTopupLineItems(String(object.id));
    } catch {
      return { ok: false, statusCode: 503, retryable: true, error: "Top-up price check unavailable." };
    }
  }
  try {
    return await params.runner.runInTransaction(async (tx) => {
      const claim = await tx.claimEvent({
        stripeEventId: event.id,
        eventType: event.type,
        livemode: Boolean(event.livemode),
      });

      if (claim === "ALREADY_PROCESSED") {
        return {
          ok: true,
          statusCode: 200,
          duplicate: true,
          eventId: event.id,
          eventType: event.type,
          handled: true,
        };
      }

      if (claim === "IN_FLIGHT") {
        throw new RollbackSentinelError({
          ok: false,
          statusCode: 409,
          retryable: true,
          error: `Stripe webhook event "${event.id}" is already in flight; retry shortly.`,
        });
      }

      const dispatched = await dispatchEventWithinTransaction(event, tx, now, {
        allowBountyPayments: params.allowBountyPayments ?? true,
        proOnly: params.requiredAppTag === "getreqs",
        expectedProPriceId: params.expectedProPriceId,
        expectedTopupUnitPriceId: params.expectedTopupUnitPriceId,
        topupMinDollars: params.topupMinDollars,
        topupMaxDollars: params.topupMaxDollars,
        verifiedLines,
      });
      if (!dispatched.ok) {
        throw new RollbackSentinelError({
          ok: false,
          statusCode: dispatched.statusCode,
          error: dispatched.error,
        });
      }

      await tx.markProcessed(event.id, now);
      return {
        ok: true,
        statusCode: 200,
        duplicate: false,
        ...(dispatched.staleIgnored ? { staleIgnored: true } : {}),
        ...(dispatched.ignoredReason ? { ignoredReason: dispatched.ignoredReason } : {}),
        eventId: event.id,
        eventType: event.type,
        handled: !dispatched.ignoredReason,
      };
    });
  } catch (err) {
    if (err instanceof RollbackSentinelError) {
      // An untagged dispute may be for a separate app or may precede our checkout
      // event. Resolve only unmatched intents, outside the rolled-back transaction.
      const intent = asNonEmptyString(object?.payment_intent);
      if (err.outcome.statusCode === 409 && event.type.startsWith("charge.dispute.") &&
          !metadata?.app && intent && params.identifyTopupIntent) {
        try {
          if (!(await params.identifyTopupIntent(intent))) {
            return { ok: true, statusCode: 200, duplicate: false, handled: false,
              ignoredReason: "other_app", eventId: event.id, eventType: event.type };
          }
        } catch {
          return { ok: false, statusCode: 503, retryable: true, error: "Payment binding unavailable." };
        }
      }
      return err.outcome;
    }
    const message = params.requiredAppTag ? "Subscription transaction failed." :
      err instanceof Error ? err.message : "Transient webhook processing error";
    await params.runner
      .recordFailure?.({
        stripeEventId: event.id,
        eventType: event.type,
        livemode: Boolean(event.livemode),
        errorMessage: message.slice(0, 500),
      })
      .catch(() => {});
    return {
      ok: false,
      statusCode: 500,
      retryable: true,
      error: `Webhook transaction rolled back; safe to retry: ${message}`,
    };
  }
}
