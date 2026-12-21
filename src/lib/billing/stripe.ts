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

const LIVE_STRIPE_AVAILABLE = false;

export interface StripeBillingOptions {
  secretKey: string;
  officialPriceId: string;
  appUrl: string;
  feeBps: number;
  /**
   * Deployment opt-in for a future release that enables live Stripe operations.
   */
  liveBillingEnabled?: boolean;
}

/**
 * Stripe billing adapter scaffolding for the Official Hosted Platform.
 *
 * SECURITY & AUDIT NOTES:
 * - Live operations stay disabled until the release gate and deployment opt-in are both enabled.
 * - Does NOT claim legal escrow or custody: payment/settlement terms, reconciliation,
 *   refunds, chargebacks/disputes, and payout compliance remain pending approval.
 * - Redirect URLs (`?checkout=returned`) are NEVER proof of payment; only verified,
 *   idempotent Stripe webhook events (`src/lib/billing/stripe-webhook.ts`) may
 *   transition funding or subscription states.
 */
export class StripeBillingProvider implements BillingProvider {
  readonly mode = "stripe" as const;
  private readonly options: StripeBillingOptions;

  constructor(options: StripeBillingOptions) {
    if (!options.secretKey) {
      throw new Error("STRIPE_SECRET_KEY is required when BILLING_PROVIDER=stripe.");
    }
    this.options = options;
  }

  private assertLiveBillingEnabled(operation: string): void {
    if (!LIVE_STRIPE_AVAILABLE || this.options.liveBillingEnabled !== true) {
      throw new Error(
        `Live Stripe billing is disabled in this release regardless of LIVE_BILLING_ENABLED; blocked operation "${operation}".`,
      );
    }
  }

  private async getClient() {
    this.assertLiveBillingEnabled("stripe.client");
    const { default: Stripe } = await import("stripe");
    return new Stripe(this.options.secretKey);
  }

  async createOfficialSubscription(userId: string, email: string): Promise<OfficialSubscriptionResult> {
    this.assertLiveBillingEnabled("createOfficialSubscription");
    if (!this.options.officialPriceId) {
      throw new Error("STRIPE_OFFICIAL_PRICE_ID must be configured for Official Account Checkout.");
    }
    const stripe = await this.getClient();
    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      customer_email: email,
      line_items: [{ price: this.options.officialPriceId, quantity: 1 }],
      metadata: { userId, tier: "OFFICIAL" },
      // Return URL is informational only; entitlements update strictly via verified webhook.
      success_url: `${this.options.appUrl}/account?checkout=returned`,
      cancel_url: `${this.options.appUrl}/account?checkout=cancelled`,
    });

    return {
      externalSubscriptionId: session.id,
      status: "PENDING_CHECKOUT",
      checkoutUrl: session.url ?? undefined,
    };
  }

  async cancelOfficialSubscription(externalSubscriptionId: string): Promise<{ status: "CANCELLED" }> {
    this.assertLiveBillingEnabled("cancelOfficialSubscription");
    const stripe = await this.getClient();
    await stripe.subscriptions.cancel(externalSubscriptionId);
    return { status: "CANCELLED" };
  }

  async fundBounty(input: FundBountyInput): Promise<FundBountyResult> {
    this.assertLiveBillingEnabled("fundBounty");
    const stripe = await this.getClient();
    const currency = (input.currency ?? "usd").toLowerCase();
    const platformFeeCents = calculatePlatformFeeCents(input.amountCents, this.options.feeBps);
    const totalChargeCents = input.amountCents + platformFeeCents;

    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [
        {
          price_data: {
            currency,
            unit_amount: totalChargeCents,
            product_data: {
              name: `Requirements Reward Funding (${input.projectId})`,
              description:
                "Optional paid reward funding pending verified settlement and requester acceptance terms.",
            },
          },
          quantity: 1,
        },
      ],
      metadata: {
        projectId: input.projectId,
        requesterId: input.requesterId,
        bountyAmountCents: String(input.amountCents),
        platformFeeCents: String(platformFeeCents),
      },
      // Redirect return is NEVER proof of payment; only verified Stripe webhooks mark FUNDED.
      success_url: `${this.options.appUrl}/projects/${encodeURIComponent(input.projectId)}?checkout=returned`,
      cancel_url: `${this.options.appUrl}/projects/${encodeURIComponent(input.projectId)}?checkout=cancelled`,
    });

    return {
      externalPaymentIntentId: session.id,
      amountCents: input.amountCents,
      platformFeeCents,
      totalChargeCents,
      currency,
      status: "PENDING_CHECKOUT",
      checkoutUrl: session.url ?? undefined,
    };
  }

  async releasePayout(input: ReleasePayoutInput): Promise<ReleasePayoutResult> {
    this.assertLiveBillingEnabled("releasePayout");
    if (!input.recipientPayoutsEnabled || !input.recipientConnectAccountId) {
      return { status: "PENDING_ONBOARDING" };
    }
    const stripe = await this.getClient();
    const transfer = await stripe.transfers.create({
      amount: input.amountCents,
      currency: input.currency.toLowerCase(),
      destination: input.recipientConnectAccountId,
      metadata: {
        bountyId: input.bountyId,
        projectId: input.projectId,
        solutionId: input.solutionId,
        recipientId: input.recipientId,
      },
    });

    return {
      status: "PAID",
      externalTransferId: transfer.id,
      paidAt: new Date(),
    };
  }

  async refundBounty(input: RefundBountyInput): Promise<RefundBountyResult> {
    this.assertLiveBillingEnabled("refundBounty");
    const stripe = await this.getClient();
    const refund = await stripe.refunds.create({
      payment_intent: input.externalPaymentIntentId,
      amount: input.amountCents,
    });

    return {
      status: "REFUNDED",
      externalRefundId: refund.id,
    };
  }
}
