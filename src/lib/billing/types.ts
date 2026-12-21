/**
 * Pluggable BillingProvider interface supporting:
 * - "disabled" (self-hosted open-source installs)
 * - "mock"     (local end-to-end testing without Stripe credentials)
 * - "stripe"   (production Official Account subscriptions + bounty escrow + Connect payouts)
 */

import type { BillingMode } from "../config.ts";

export interface OfficialSubscriptionResult {
  externalSubscriptionId: string;
  status: "ACTIVE" | "PENDING_CHECKOUT";
  checkoutUrl?: string;
  currentPeriodEnd?: Date;
}

export interface FundBountyInput {
  projectId: string;
  requesterId: string;
  amountCents: number;
  currency?: string;
}

export interface FundBountyResult {
  externalPaymentIntentId: string;
  amountCents: number;
  platformFeeCents: number;
  totalChargeCents: number;
  currency: string;
  status: "FUNDED" | "PENDING_CHECKOUT";
  checkoutUrl?: string;
}

export interface ReleasePayoutInput {
  bountyId: string;
  projectId: string;
  solutionId: string;
  recipientId: string;
  recipientPayoutsEnabled: boolean;
  recipientConnectAccountId?: string | null;
  amountCents: number;
  currency: string;
}

export interface ReleasePayoutResult {
  status: "PAID" | "PENDING_ONBOARDING" | "PROCESSING";
  externalTransferId?: string;
  paidAt?: Date;
}

export interface RefundBountyInput {
  externalPaymentIntentId: string;
  amountCents: number;
  reason?: string;
}

export interface RefundBountyResult {
  status: "REFUNDED";
  externalRefundId: string;
}

export interface BillingProvider {
  readonly mode: BillingMode;
  createOfficialSubscription(userId: string, email: string): Promise<OfficialSubscriptionResult>;
  cancelOfficialSubscription(externalSubscriptionId: string): Promise<{ status: "CANCELLED" }>;
  fundBounty(input: FundBountyInput): Promise<FundBountyResult>;
  releasePayout(input: ReleasePayoutInput): Promise<ReleasePayoutResult>;
  refundBounty(input: RefundBountyInput): Promise<RefundBountyResult>;
}

export function calculatePlatformFeeCents(amountCents: number, feeBps: number): number {
  if (amountCents <= 0 || feeBps <= 0) return 0;
  return Math.round((amountCents * feeBps) / 10_000);
}
