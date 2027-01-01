/**
 * Prisma/PostgreSQL implementation of `TransactionalWebhookRunner`.
 *
 * Enforces inside ONE PostgreSQL ACID transaction:
 * - Atomic event claim (`INSERT ... ON CONFLICT ("stripeEventId") DO NOTHING`) + `FOR UPDATE` row lock.
 * - Strict reward payment binding verification (provider === STRIPE, requester account match,
 *   checkout session ID match, exact-cent total === amountCents + platformFeeCents, currency match).
 * - Out-of-order subscription event guard (locks subscription row `FOR UPDATE`, refuses to let a
 *   strictly older `event.created` timestamp regress a newer subscription state or revive a
 *   terminal `CANCELLED` subscription from a stale event).
 * - Strict `STRIPE`-only refund/dispute matching (rejects unknown/non-Stripe/currency-mismatched rows).
 *
 * Shared-account Pro events require an existing customer binding. Ordering uses
 * the event watermark and rejects ambiguous same-second transitions.
 */

import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { getEffectiveAccountTier, type SubscriptionPlanType } from "../entitlements.ts";
import {
  WebhookBindingError,
  evaluateSubscriptionWatermark,
  type DiscoveryTopupDisputeInput,
  type DiscoveryTopupGrantedInput,
  type DiscoveryTopupRefundInput,
  type RewardDisputeTransitionInput,
  type RewardFundedTransitionInput,
  type RewardRefundTransitionInput,
  type StripeWebhookTransactionContext,
  type SubscriptionTransitionInput,
  type TransactionalWebhookRunner,
  type WebhookClaimOutcome,
} from "./stripe-webhook.ts";

export function createPrismaWebhookRunner(prisma: PrismaClient): TransactionalWebhookRunner {
  return {
    async runInTransaction<T>(fn: (tx: StripeWebhookTransactionContext) => Promise<T>): Promise<T> {
      return prisma.$transaction(async (ptx) => {
        const ctx: StripeWebhookTransactionContext = {
          async claimEvent({ stripeEventId, eventType, livemode }): Promise<WebhookClaimOutcome> {
            const generatedId = `whe_${randomBytes(12).toString("hex")}`;
            const inserted = await ptx.$queryRaw<Array<{ id: string }>>`
              INSERT INTO "StripeWebhookEvent" (
                "id", "stripeEventId", "eventType", "status", "livemode", "attemptCount", "createdAt", "updatedAt"
              )
              VALUES (
                ${generatedId}, ${stripeEventId}, ${eventType}, 'PROCESSING'::"WebhookEventStatus", ${livemode}, 1, NOW() AT TIME ZONE 'UTC', NOW() AT TIME ZONE 'UTC'
              )
              ON CONFLICT ("stripeEventId") DO NOTHING
              RETURNING "id"
            `;
            if (inserted.length > 0) {
              return "CLAIMED";
            }

            const existing = await ptx.$queryRaw<Array<{ status: string }>>`
              SELECT "status"::text AS "status"
              FROM "StripeWebhookEvent"
              WHERE "stripeEventId" = ${stripeEventId}
              FOR UPDATE
            `;
            const status = existing[0]?.status;
            if (status === "PROCESSED" || status === "IGNORED") {
              return "ALREADY_PROCESSED";
            }
            if (status === "FAILED") {
              const reclaimed = await ptx.$executeRaw`
                UPDATE "StripeWebhookEvent"
                SET "status" = 'PROCESSING'::"WebhookEventStatus",
                    "attemptCount" = "attemptCount" + 1,
                    "lastError" = NULL,
                    "updatedAt" = NOW() AT TIME ZONE 'UTC'
                WHERE "stripeEventId" = ${stripeEventId}
                  AND "status" = 'FAILED'::"WebhookEventStatus"
              `;
              return reclaimed > 0 ? "CLAIMED" : "IN_FLIGHT";
            }
            return "IN_FLIGHT";
          },

          async markProcessed(stripeEventId: string, processedAt: Date): Promise<void> {
            await ptx.stripeWebhookEvent.update({
              where: { stripeEventId },
              data: {
                status: "PROCESSED",
                processedAt,
                lastError: null,
              },
            });
          },

          async applySubscriptionState(
            input: SubscriptionTransitionInput,
          ): Promise<{ applied: boolean; reason?: string }> {
            // Lock existing subscription row FOR UPDATE so distinct concurrent events serialize
            const locked = await ptx.$queryRaw<
              Array<{
                id: string;
                userId: string;
                provider: string;
                plan: SubscriptionPlanType;
                status: string;
                lastStripeEventCreatedAt: Date | null;
                lastStripeEventId: string | null;
              }>
            >`
              SELECT "id", "userId", "provider"::text AS "provider", "plan"::text AS "plan",
                     "status"::text AS "status", "lastStripeEventCreatedAt", "lastStripeEventId"
              FROM "Subscription"
              WHERE "externalId" = ${input.externalSubscriptionId}
              FOR UPDATE
            `;
            const existing = locked[0] ?? null;

            if (existing && existing.provider !== "STRIPE") {
              throw new WebhookBindingError(
                400,
                `Subscription "${input.externalSubscriptionId}" belongs to non-STRIPE provider "${existing.provider}".`,
              );
            }
            if (existing && input.userId && existing.userId !== input.userId) {
              throw new WebhookBindingError(
                400,
                `Subscription "${input.externalSubscriptionId}" user binding mismatch.`,
              );
            }
            if (existing && input.plan && existing.plan !== input.plan) {
              throw new WebhookBindingError(
                400,
                `Subscription "${input.externalSubscriptionId}" plan binding mismatch.`,
              );
            }

            // Durable transactional watermark guard (interim safeguard; fails closed on equal timestamps)
            const decision = evaluateSubscriptionWatermark({
              existing,
              incomingStatus: input.status,
              incomingEventCreatedAt: input.eventCreatedAt,
              incomingStripeEventId: input.stripeEventId,
            });
            if (decision.action === "IGNORE_STALE") {
              return { applied: false, reason: decision.reason };
            }
            if (decision.action === "FAIL_CLOSED_AMBIGUOUS") {
              throw new WebhookBindingError(
                409,
                `Ambiguous equal event.created timestamp (${input.eventCreatedAt.toISOString()}) for distinct event "${input.stripeEventId}" on subscription "${input.externalSubscriptionId}"; refusing to invent ordering without authoritative Stripe API reconciliation.`,
              );
            }

            const targetUserId = existing?.userId ?? input.userId;
            if (!targetUserId) {
              throw new WebhookBindingError(
                400,
                `Cannot reconcile subscription "${input.externalSubscriptionId}": no matching user found.`,
              );
            }
            const plan = existing?.plan ?? input.plan;
            if (!plan) {
              throw new WebhookBindingError(
                400,
                `Cannot reconcile subscription "${input.externalSubscriptionId}": no recognized plan found.`,
              );
            }

            // Serialize tier recomputation across this user's distinct subscriptions.
            const lockedUser = await ptx.$queryRaw<Array<{ id: string; stripeCustomerId: string | null }>>`
              SELECT "id", "stripeCustomerId" FROM "User" WHERE "id" = ${targetUserId} FOR UPDATE
            `;
            if (lockedUser.length === 0) {
              throw new WebhookBindingError(
                400,
                `Cannot reconcile subscription "${input.externalSubscriptionId}": no matching user found.`,
              );
            }
            if (input.requireLinkedCustomer &&
                (!input.stripeCustomerId || lockedUser[0].stripeCustomerId !== input.stripeCustomerId)) {
              throw new WebhookBindingError(400, "Stripe customer binding mismatch.");
            }
            const shouldAttachCustomer =
              Boolean(input.stripeCustomerId) && !lockedUser[0].stripeCustomerId;

            if (existing) {
              await ptx.subscription.update({
                where: { id: existing.id },
                data: {
                  status: input.status,
                  lastStripeEventCreatedAt: input.eventCreatedAt,
                  lastStripeEventId: input.stripeEventId,
                  ...(input.currentPeriodEnd !== undefined
                    ? { currentPeriodEnd: input.currentPeriodEnd }
                    : {}),
                },
              });
            } else {
              await ptx.subscription.create({
                data: {
                  userId: targetUserId,
                  provider: "STRIPE",
                  plan,
                  externalId: input.externalSubscriptionId,
                  status: input.status,
                  currentPeriodEnd: input.currentPeriodEnd ?? null,
                  lastStripeEventCreatedAt: input.eventCreatedAt,
                  lastStripeEventId: input.stripeEventId,
                },
              });
            }

            const activeSubscriptions = await ptx.subscription.findMany({
              where: { userId: targetUserId, status: "ACTIVE" },
              select: { plan: true, status: true, currentPeriodEnd: true },
            });
            await ptx.user.update({
              where: { id: targetUserId },
              data: {
                accountTier: getEffectiveAccountTier(activeSubscriptions, input.processedAt),
                ...(shouldAttachCustomer ? { stripeCustomerId: input.stripeCustomerId } : {}),
              },
            });
            return { applied: true };
          },

          async applyRewardFunded(input: RewardFundedTransitionInput): Promise<void> {
            const bounty = await ptx.bounty.findUnique({
              where: { projectId: input.projectId },
              include: { project: { select: { id: true, authorId: true, status: true } } },
            });
            if (!bounty) {
              throw new WebhookBindingError(400, `No reward record found for project "${input.projectId}".`);
            }
            if (bounty.provider !== "STRIPE") {
              throw new WebhookBindingError(
                400,
                `Refusing to fund non-STRIPE reward (${bounty.provider}) from Stripe webhook.`,
              );
            }
            if (bounty.project.authorId !== input.requesterId) {
              throw new WebhookBindingError(
                400,
                `Reward requester mismatch for project "${input.projectId}".`,
              );
            }
            if (bounty.currency.toLowerCase() !== input.currency.toLowerCase()) {
              throw new WebhookBindingError(
                400,
                `Reward currency mismatch: expected "${bounty.currency}", got "${input.currency}".`,
              );
            }
            const expectedTotalCents = bounty.amountCents + bounty.platformFeeCents;
            if (input.amountTotalCents !== expectedTotalCents) {
              throw new WebhookBindingError(
                400,
                `Reward total mismatch: expected ${expectedTotalCents} cents, got ${input.amountTotalCents} cents.`,
              );
            }
            if (
              bounty.externalPaymentIntentId &&
              bounty.externalPaymentIntentId !== input.checkoutSessionId &&
              bounty.externalPaymentIntentId !== input.externalPaymentIntentId
            ) {
              throw new WebhookBindingError(
                400,
                `Checkout session binding mismatch for project "${input.projectId}".`,
              );
            }

            if (bounty.status === "UNFUNDED") {
              await ptx.bounty.update({
                where: { id: bounty.id },
                data: {
                  status: "FUNDED",
                  externalPaymentIntentId: input.externalPaymentIntentId,
                  fundedAt: input.fundedAt,
                },
              });
              await ptx.project.updateMany({
                where: { id: input.projectId, status: "DRAFT" },
                data: { status: "OPEN" },
              });
            }
          },

          async applyRewardRefunded(input: RewardRefundTransitionInput): Promise<void> {
            const bounty = await ptx.bounty.findUnique({
              where: { externalPaymentIntentId: input.externalPaymentIntentId },
            });
            if (!bounty) {
              throw new WebhookBindingError(
                400,
                `No reward found for refunded payment_intent "${input.externalPaymentIntentId}".`,
              );
            }
            if (bounty.provider !== "STRIPE") {
              throw new WebhookBindingError(400, "Refusing to refund non-STRIPE reward via Stripe webhook.");
            }
            if (bounty.currency.toLowerCase() !== input.currency.toLowerCase()) {
              throw new WebhookBindingError(400, "Refund currency does not match reward currency.");
            }
            if (bounty.status === "RELEASED") {
              throw new WebhookBindingError(
                409,
                "Cannot automatically refund an already-RELEASED reward; requires manual payout reversal reconciliation.",
              );
            }
            if (bounty.status === "FUNDED" || bounty.status === "DISPUTED") {
              await ptx.bounty.update({
                where: { id: bounty.id },
                data: { status: "REFUNDED" },
              });
            }
          },

          async applyRewardDisputed(input: RewardDisputeTransitionInput): Promise<void> {
            const bounty = await ptx.bounty.findUnique({
              where: { externalPaymentIntentId: input.externalPaymentIntentId },
            });
            if (!bounty) {
              throw new WebhookBindingError(
                400,
                `No reward found for disputed payment_intent "${input.externalPaymentIntentId}".`,
              );
            }
            if (bounty.provider !== "STRIPE") {
              throw new WebhookBindingError(400, "Refusing to dispute non-STRIPE reward via Stripe webhook.");
            }
            if (bounty.currency.toLowerCase() !== input.currency.toLowerCase()) {
              throw new WebhookBindingError(400, "Dispute currency does not match reward currency.");
            }
            if (bounty.status === "FUNDED") {
              await ptx.bounty.update({
                where: { id: bounty.id },
                data: { status: "DISPUTED" },
              });
            }
          },

          async applyDiscoveryTopupGranted(
            input: DiscoveryTopupGrantedInput,
          ): Promise<{ applied: boolean }> {
            const lockedUser = await ptx.$queryRaw<Array<{ id: string; stripeCustomerId: string | null }>>`
              SELECT "id", "stripeCustomerId" FROM "User" WHERE "id" = ${input.userId} FOR UPDATE
            `;
            if (lockedUser.length === 0) {
              throw new WebhookBindingError(400, `No user found for discovery top-up "${input.checkoutSessionId}".`);
            }
            if (
              !input.stripeCustomerId ||
              lockedUser[0].stripeCustomerId !== input.stripeCustomerId
            ) {
              throw new WebhookBindingError(400, "Stripe customer binding mismatch on discovery top-up.");
            }

            const purchaseId = `aic_${randomBytes(12).toString("hex")}`;
            const inserted = await ptx.$queryRaw<Array<{ id: string }>>`
              INSERT INTO "AiCreditPurchase" (
                "id", "userId", "creditScope", "stripeCheckoutSessionId", "stripePaymentIntentId",
                "amountCents", "currency", "creditsGranted", "creditsRevoked", "status", "grantedAt", "updatedAt"
              )
              VALUES (
                ${purchaseId}, ${input.userId}, 'DISCOVERY', ${input.checkoutSessionId}, ${input.externalPaymentIntentId},
                ${input.amountCents}, ${input.currency}, ${input.creditsGranted}, 0,
                'GRANTED'::"AiCreditPurchaseStatus", ${input.grantedAt}, NOW() AT TIME ZONE 'UTC'
              )
              ON CONFLICT ("stripeCheckoutSessionId") DO NOTHING
              RETURNING "id"
            `;
            if (inserted.length === 0) {
              return { applied: false };
            }

            await ptx.$executeRaw`
              UPDATE "User"
              SET "aiDiscoveryBonusCredits" = "aiDiscoveryBonusCredits" + ${input.creditsGranted},
                  "updatedAt" = NOW() AT TIME ZONE 'UTC'
              WHERE "id" = ${input.userId}
            `;
            return { applied: true };
          },

          async applyDiscoveryTopupRefunded(
            input: DiscoveryTopupRefundInput,
          ): Promise<{ matched: boolean }> {
            const locked = await ptx.$queryRaw<
              Array<{
                id: string;
                userId: string;
                amountCents: number;
                currency: string;
                creditsGranted: number;
                creditsRevoked: number;
                status: string;
              }>
            >`
              SELECT "id", "userId", "amountCents", "currency", "creditsGranted", "creditsRevoked", "status"::text AS "status"
              FROM "AiCreditPurchase"
              WHERE "stripePaymentIntentId" = ${input.externalPaymentIntentId}
              FOR UPDATE
            `;
            const purchase = locked[0];
            if (!purchase) return { matched: false };
            if (purchase.currency.toLowerCase() !== input.currency.toLowerCase()) {
              throw new WebhookBindingError(400, "Refund currency does not match top-up purchase currency.");
            }
            const denominator = Math.max(purchase.amountCents, input.amountCapturedCents);
            const ratio = Math.min(1, input.amountRefundedCents / denominator);
            const targetRevoked = Math.min(
              purchase.creditsGranted,
              Math.max(purchase.creditsRevoked, Math.ceil(ratio * purchase.creditsGranted)),
            );
            const delta = Math.max(0, targetRevoked - purchase.creditsRevoked);
            const nextStatus =
              targetRevoked >= purchase.creditsGranted ? "REFUNDED" : "PARTIALLY_REFUNDED";

            await ptx.$executeRaw`
              UPDATE "AiCreditPurchase"
              SET "creditsRevoked" = ${targetRevoked},
                  "status" = ${nextStatus}::"AiCreditPurchaseStatus",
                  "updatedAt" = NOW() AT TIME ZONE 'UTC'
              WHERE "id" = ${purchase.id}
            `;
            if (delta > 0) {
              await ptx.$executeRaw`
                UPDATE "User"
                SET "aiDiscoveryBonusCredits" = GREATEST(0, "aiDiscoveryBonusCredits" - ${delta}),
                    "updatedAt" = NOW() AT TIME ZONE 'UTC'
                WHERE "id" = ${purchase.userId}
              `;
            }
            return { matched: true };
          },

          async applyDiscoveryTopupDisputed(
            input: DiscoveryTopupDisputeInput,
          ): Promise<{ matched: boolean }> {
            const locked = await ptx.$queryRaw<
              Array<{
                id: string;
                userId: string;
                currency: string;
                creditsGranted: number;
                creditsRevoked: number;
              }>
            >`
              SELECT "id", "userId", "currency", "creditsGranted", "creditsRevoked"
              FROM "AiCreditPurchase"
              WHERE "stripePaymentIntentId" = ${input.externalPaymentIntentId}
              FOR UPDATE
            `;
            const purchase = locked[0];
            if (!purchase) return { matched: false };
            if (purchase.currency.toLowerCase() !== input.currency.toLowerCase()) {
              throw new WebhookBindingError(400, "Dispute currency does not match top-up purchase currency.");
            }
            const delta = Math.max(0, purchase.creditsGranted - purchase.creditsRevoked);
            await ptx.$executeRaw`
              UPDATE "AiCreditPurchase"
              SET "creditsRevoked" = ${purchase.creditsGranted},
                  "status" = 'DISPUTED'::"AiCreditPurchaseStatus",
                  "updatedAt" = NOW() AT TIME ZONE 'UTC'
              WHERE "id" = ${purchase.id}
            `;
            if (delta > 0) {
              await ptx.$executeRaw`
                UPDATE "User"
                SET "aiDiscoveryBonusCredits" = GREATEST(0, "aiDiscoveryBonusCredits" - ${delta}),
                    "updatedAt" = NOW() AT TIME ZONE 'UTC'
                WHERE "id" = ${purchase.userId}
              `;
            }
            return { matched: true };
          },
        };

        return fn(ctx);
      });
    },

    async recordFailure({ stripeEventId, eventType, livemode, errorMessage }): Promise<void> {
      // A delayed failure reporter must never reopen a successful delivery.
      // The conflict check and update run under a single PostgreSQL row lock.
      const id = `whe_${randomBytes(12).toString("hex")}`;
      await prisma.$executeRaw`
        INSERT INTO "StripeWebhookEvent"
          ("id", "stripeEventId", "eventType", "status", "livemode", "attemptCount", "lastError", "createdAt", "updatedAt")
        VALUES (${id}, ${stripeEventId}, ${eventType}, 'FAILED'::"WebhookEventStatus", ${livemode}, 1, ${errorMessage},
                NOW() AT TIME ZONE 'UTC', NOW() AT TIME ZONE 'UTC')
        ON CONFLICT ("stripeEventId") DO UPDATE SET
          "attemptCount" = "StripeWebhookEvent"."attemptCount" + 1,
          "lastError" = EXCLUDED."lastError",
          "updatedAt" = EXCLUDED."updatedAt"
        WHERE "StripeWebhookEvent"."status" = 'FAILED'::"WebhookEventStatus"
      `;
    },
  };
}
