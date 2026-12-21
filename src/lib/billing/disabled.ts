import type {
  BillingProvider,
  FundBountyInput,
  RefundBountyInput,
  ReleasePayoutInput,
} from "./types.ts";

/**
 * No-op billing provider used by default in PLATFORM_MODE=self-hosted.
 * Keeps open-source workplace deployments completely free of payment dependencies.
 */
export class DisabledBillingProvider implements BillingProvider {
  readonly mode = "disabled" as const;

  async createOfficialSubscription(_userId: string, _email: string): Promise<never> {
    throw new Error("Billing is disabled in this deployment (BILLING_PROVIDER=disabled).");
  }

  async cancelOfficialSubscription(_externalSubscriptionId: string): Promise<never> {
    throw new Error("Billing is disabled in this deployment (BILLING_PROVIDER=disabled).");
  }

  async fundBounty(_input: FundBountyInput): Promise<never> {
    throw new Error("Paid bounties are disabled in this deployment (BILLING_PROVIDER=disabled).");
  }

  async releasePayout(_input: ReleasePayoutInput): Promise<never> {
    throw new Error("Payouts are disabled in this deployment (BILLING_PROVIDER=disabled).");
  }

  async refundBounty(_input: RefundBountyInput): Promise<never> {
    throw new Error("Refunds are disabled in this deployment (BILLING_PROVIDER=disabled).");
  }
}
