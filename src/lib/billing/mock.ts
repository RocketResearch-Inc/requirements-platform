import { randomUUID } from "node:crypto";
import {
  calculatePlatformFeeCents,
  type BillingProvider,
  type FundBountyInput,
  type FundBountyResult,
  type OfficialSubscriptionResult,
  type RefundBountyInput,
  type RefundBountyResult,
  type ReleasePayoutInput,
  type ReleasePayoutResult,
} from "./types.ts";

/**
 * Local in-memory / deterministic mock billing provider for end-to-end testing
 * of Official Account subscriptions, bounty escrow funding, and implementer payouts
 * without needing live Stripe credentials.
 */
export class MockBillingProvider implements BillingProvider {
  readonly mode = "mock" as const;
  private readonly feeBps: number;

  constructor(feeBps = 500) {
    this.feeBps = feeBps;
  }

  async createOfficialSubscription(userId: string, _email: string): Promise<OfficialSubscriptionResult> {
    const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
    return {
      externalSubscriptionId: `mock_sub_${userId}_${randomUUID().slice(0, 8)}`,
      status: "ACTIVE",
      currentPeriodEnd: new Date(Date.now() + thirtyDaysMs),
    };
  }

  async cancelOfficialSubscription(_externalSubscriptionId: string): Promise<{ status: "CANCELLED" }> {
    return { status: "CANCELLED" };
  }

  async fundBounty(input: FundBountyInput): Promise<FundBountyResult> {
    if (!Number.isInteger(input.amountCents) || input.amountCents <= 0) {
      throw new Error("Bounty amount must be a positive integer in cents.");
    }
    const platformFeeCents = calculatePlatformFeeCents(input.amountCents, this.feeBps);
    return {
      externalPaymentIntentId: `mock_pi_${input.projectId}_${randomUUID().slice(0, 8)}`,
      amountCents: input.amountCents,
      platformFeeCents,
      totalChargeCents: input.amountCents + platformFeeCents,
      currency: (input.currency ?? "usd").toLowerCase(),
      status: "FUNDED",
    };
  }

  async releasePayout(input: ReleasePayoutInput): Promise<ReleasePayoutResult> {
    if (!input.recipientPayoutsEnabled) {
      return {
        status: "PENDING_ONBOARDING",
      };
    }
    return {
      status: "PAID",
      externalTransferId: `mock_tr_${input.solutionId}_${randomUUID().slice(0, 8)}`,
      paidAt: new Date(),
    };
  }

  async refundBounty(input: RefundBountyInput): Promise<RefundBountyResult> {
    return {
      status: "REFUNDED",
      externalRefundId: `mock_re_${input.externalPaymentIntentId.slice(0, 12)}_${randomUUID().slice(0, 6)}`,
    };
  }
}
