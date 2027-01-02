/**
 * Pro Membership Stripe Checkout & Customer Portal service.
 *
 * Security & Product Guarantees:
 * - Pure, injectable gateway/repository interfaces for complete offline unit testing.
 * - Redirect URLs (`?checkout=returned`) are NEVER proof of payment; only verified
 *   Stripe webhook events (`POST /api/webhooks/stripe`) mutate Subscription / User tier.
 * - Attaches `{ userId, tier: "PRO" }` metadata on BOTH Checkout Session and
 *   `subscription_data` so every lifecycle webhook binds cleanly to the paying account.
 * - Keeps multi-party project bounty / Connect payouts out of scope here.
 */

import { createHash } from "node:crypto";
import type { PlatformConfig } from "../config.ts";
import { isProMemberActive, type EntitlementUser } from "../entitlements.ts";
import {
  validateTopupDollarAmount,
  type DiscoveryTopupConfig,
} from "./topup-config.ts";

export function buildStripeCustomerIdempotencyKey(userId: string, email: string): string {
  const digest = createHash("sha256")
    .update(`${userId.trim()}:${email.trim().toLowerCase()}`)
    .digest("hex")
    .slice(0, 32);
  return `getreqs-cus-${digest}`;
}

export interface ProBillingUserRecord {
  id: string;
  email: string | null;
  stripeCustomerId: string | null;
}

export interface ProBillingRepository {
  findBillingUser(userId: string): Promise<ProBillingUserRecord | null>;
  saveStripeCustomerId(userId: string, stripeCustomerId: string): Promise<string | void>;
}

export interface ProStripeGateway {
  createCustomer(params: { email: string; userId: string }): Promise<{ customerId: string }>;
  createProCheckoutSession(params: {
    customerId: string;
    priceId: string;
    userId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ sessionId: string; url: string | null }>;
  createTopupCheckoutSession?(params: {
    customerId: string;
    unitPriceId: string;
    creditsPerDollar: number;
    dollars: number;
    minDollars: number;
    maxDollars: number;
    userId: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<{ sessionId: string; url: string | null }>;
  createBillingPortalSession(params: {
    customerId: string;
    returnUrl: string;
    configurationId: string;
  }): Promise<{ url: string }>;
}

export type CreateProCheckoutOutcome =
  | { ok: true; statusCode: 200; checkoutUrl: string; sessionId: string }
  | { ok: false; statusCode: 400 | 401 | 502 | 503; error: string };

export type CreateProPortalOutcome =
  | { ok: true; statusCode: 200; portalUrl: string }
  | { ok: false; statusCode: 400 | 401 | 502 | 503; error: string };

export function createStripeSdkProGateway(secretKey: string): ProStripeGateway {
  let clientPromise: Promise<import("stripe").default> | null = null;
  async function getClient() {
    if (!clientPromise) {
      clientPromise = import("stripe").then(({ default: Stripe }) => new Stripe(secretKey));
    }
    return clientPromise;
  }

  return {
    async createCustomer({ email, userId }) {
      const stripe = await getClient();
      const normalizedEmail = email.trim().toLowerCase();
      try {
        const existing = await stripe.customers.list({ email: normalizedEmail, limit: 10 });
        const matched = existing.data.find(
          (candidate) =>
            !candidate.deleted &&
            candidate.metadata?.userId === userId &&
            (!candidate.metadata?.app || candidate.metadata.app === "getreqs"),
        );
        if (matched) {
          return { customerId: matched.id };
        }
      } catch {
        // Restricted keys without Customers:Read fall back to idempotent creation below.
      }
      const customer = await stripe.customers.create(
        {
          email: normalizedEmail,
          metadata: { app: "getreqs", userId },
        },
        {
          idempotencyKey: buildStripeCustomerIdempotencyKey(userId, normalizedEmail),
        },
      );
      return { customerId: customer.id };
    },

    async createProCheckoutSession({ customerId, priceId, userId, successUrl, cancelUrl }) {
      const stripe = await getClient();
      const session = await stripe.checkout.sessions.create({
        mode: "subscription",
        customer: customerId,
        line_items: [{ price: priceId, quantity: 1 }],
        allow_promotion_codes: false,
        metadata: { app: "getreqs", userId, tier: "PRO" },
        subscription_data: {
          metadata: { app: "getreqs", userId, tier: "PRO" },
        },
        success_url: successUrl,
        cancel_url: cancelUrl,
      });
      return { sessionId: session.id, url: session.url ?? null };
    },

    async createTopupCheckoutSession({
      customerId,
      unitPriceId,
      creditsPerDollar,
      dollars,
      minDollars,
      maxDollars,
      userId,
      successUrl,
      cancelUrl,
    }) {
      const stripe = await getClient();
      const unit = await stripe.prices.retrieve(unitPriceId);
      if (!unit.active || unit.type !== "one_time" || unit.currency !== "usd" || unit.unit_amount !== 100 ||
          unit.unit_amount_decimal !== "100" || unit.billing_scheme !== "per_unit" ||
          unit.transform_quantity || unit.custom_unit_amount) throw new Error("Invalid top-up price");
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        currency: "usd",
        payment_method_types: ["card"],
        adaptive_pricing: { enabled: false },
        customer: customerId,
        line_items: [
          {
            price: unitPriceId,
            quantity: dollars,
            adjustable_quantity: {
              enabled: true,
              minimum: minDollars,
              maximum: maxDollars,
            },
          },
        ],
        allow_promotion_codes: false,
        metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", userId, creditsPerDollar: String(creditsPerDollar) },
        payment_intent_data: {
          metadata: { app: "getreqs", kind: "AI_DISCOVERY_TOPUP", userId, creditsPerDollar: String(creditsPerDollar) },
        },
        success_url: successUrl,
        cancel_url: cancelUrl,
      });
      return { sessionId: session.id, url: session.url ?? null };
    },

    async createBillingPortalSession({ customerId, returnUrl, configurationId }) {
      const stripe = await getClient();
      const portal = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
        configuration: configurationId,
      });
      return { url: portal.url };
    },
  };
}

export async function startProCheckout(params: {
  user: EntitlementUser | null;
  config: Pick<PlatformConfig, "proBillingEnabled" | "appUrl">;
  proPriceId: string | undefined;
  repo: ProBillingRepository;
  gateway: ProStripeGateway;
}): Promise<CreateProCheckoutOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in to upgrade to Pro Membership." };
  }
  if (params.user.hasActiveProSubscription || params.user.hasActiveOfficialSubscription) {
    return { ok: false, statusCode: 400, error: "Membership is already active." };
  }
  const priceId = params.proPriceId?.trim();
  if (!params.config.proBillingEnabled || !priceId) {
    return {
      ok: false,
      statusCode: 503,
      error: "Live Pro Membership checkout is not enabled on this deployment.",
    };
  }

  const record = await params.repo.findBillingUser(params.user.id);
  const email = record?.email?.trim() || params.user.email?.trim() || "";
  if (!record || !email || !params.user.emailVerified || record.id !== params.user.id ||
      email.toLowerCase() !== params.user.email.trim().toLowerCase()) {
    return {
      ok: false,
      statusCode: 400,
      error: "A verified account email address is required before starting checkout.",
    };
  }

  try {
    let customerId = record.stripeCustomerId?.trim() || "";
    if (!customerId) {
      const created = await params.gateway.createCustomer({ email, userId: record.id });
      customerId = created.customerId;
      const persisted = await params.repo.saveStripeCustomerId(record.id, customerId);
      if (typeof persisted === "string" && persisted.trim().length > 0) {
        customerId = persisted.trim();
      }
    }

    const session = await params.gateway.createProCheckoutSession({
      customerId,
      priceId,
      userId: record.id,
      successUrl: `${params.config.appUrl}/account?checkout=returned`,
      cancelUrl: `${params.config.appUrl}/account?checkout=cancelled`,
    });

    if (!session.url) {
      return {
        ok: false,
        statusCode: 502,
        error: "Stripe Checkout did not return a redirect URL.",
      };
    }

    return {
      ok: true,
      statusCode: 200,
      checkoutUrl: session.url,
      sessionId: session.sessionId,
    };
  } catch {
    return {
      ok: false,
      statusCode: 502,
      error: "Unable to start Stripe Checkout.",
    };
  }
}

export async function startProBillingPortal(params: {
  user: EntitlementUser | null;
  config: Pick<PlatformConfig, "proBillingEnabled" | "appUrl">;
  portalConfigurationId?: string;
  repo: Pick<ProBillingRepository, "findBillingUser">;
  gateway: Pick<ProStripeGateway, "createBillingPortalSession">;
}): Promise<CreateProPortalOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in to manage your subscription." };
  }
  if (!params.config.proBillingEnabled) {
    return {
      ok: false,
      statusCode: 503,
      error: "Stripe Customer Portal is not enabled on this deployment.",
    };
  }

  const record = await params.repo.findBillingUser(params.user.id);
  const customerId = record?.stripeCustomerId?.trim() || "";
  if (!customerId || record?.id !== params.user.id) {
    return {
      ok: false,
      statusCode: 400,
      error: "No Stripe billing customer is linked to this account yet.",
    };
  }

  try {
    const configurationId = params.portalConfigurationId?.trim();
    if (!configurationId || !/^bpc_[A-Za-z0-9_]+$/.test(configurationId)) {
      return { ok: false, statusCode: 503, error: "A dedicated Stripe portal is required." };
    }
    const portal = await params.gateway.createBillingPortalSession({
      customerId,
      returnUrl: `${params.config.appUrl}/account`,
      configurationId,
    });
    return { ok: true, statusCode: 200, portalUrl: portal.url };
  } catch {
    return {
      ok: false,
      statusCode: 502,
      error: "Unable to open Stripe Customer Portal.",
    };
  }
}

export type CreateTopupCheckoutOutcome =
  | {
      ok: true;
      statusCode: 200;
      checkoutUrl: string;
      sessionId: string;
      dollars: number;
      credits: number;
    }
  | { ok: false; statusCode: 400 | 401 | 403 | 502 | 503; error: string };

const ALLOWED_TOPUP_RETURN_PATHS = new Set(["/account", "/spec-builder"]);

export async function startDiscoveryTopupCheckout(params: {
  user: EntitlementUser | null;
  dollars: unknown;
  returnPath?: unknown;
  config: Pick<PlatformConfig, "proBillingEnabled" | "appUrl">;
  topupConfig: DiscoveryTopupConfig;
  repo: ProBillingRepository;
  gateway: ProStripeGateway;
}): Promise<CreateTopupCheckoutOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in to top up discovery credits." };
  }
  if (!isProMemberActive(params.user)) {
    return {
      ok: false,
      statusCode: 403,
      error: "An active Pro or Official membership is required before purchasing top-up credits.",
    };
  }
  if (
    !params.config.proBillingEnabled ||
    !params.topupConfig.salesEnabled ||
    !params.topupConfig.enabled ||
    !params.topupConfig.unitPriceId ||
    !params.gateway.createTopupCheckoutSession
  ) {
    return {
      ok: false,
      statusCode: 503,
      error: "Discovery credit top-ups are not enabled on this deployment.",
    };
  }

  const amount = validateTopupDollarAmount(params.dollars, params.topupConfig);
  if (!amount.ok) {
    return { ok: false, statusCode: 400, error: amount.error };
  }

  const record = await params.repo.findBillingUser(params.user.id);
  const email = record?.email?.trim() || params.user.email?.trim() || "";
  if (
    !record ||
    !email ||
    !params.user.emailVerified ||
    record.id !== params.user.id ||
    email.toLowerCase() !== params.user.email.trim().toLowerCase()
  ) {
    return {
      ok: false,
      statusCode: 400,
      error: "A verified account email address is required before starting checkout.",
    };
  }

  const safeReturnPath =
    typeof params.returnPath === "string" && ALLOWED_TOPUP_RETURN_PATHS.has(params.returnPath.trim())
      ? params.returnPath.trim()
      : "/account";

  try {
    let customerId = record.stripeCustomerId?.trim() || "";
    if (!customerId) {
      const created = await params.gateway.createCustomer({ email, userId: record.id });
      customerId = created.customerId;
      const persisted = await params.repo.saveStripeCustomerId(record.id, customerId);
      if (typeof persisted === "string" && persisted.trim().length > 0) {
        customerId = persisted.trim();
      }
    }

    const session = await params.gateway.createTopupCheckoutSession({
      customerId,
      unitPriceId: params.topupConfig.unitPriceId,
      creditsPerDollar: params.topupConfig.creditsPerDollar,
      dollars: amount.dollars,
      minDollars: params.topupConfig.minDollars,
      maxDollars: params.topupConfig.maxDollars,
      userId: record.id,
      successUrl: `${params.config.appUrl}${safeReturnPath}?topup=returned`,
      cancelUrl: `${params.config.appUrl}${safeReturnPath}?topup=cancelled`,
    });

    if (!session.url) {
      return {
        ok: false,
        statusCode: 502,
        error: "Stripe Checkout did not return a redirect URL.",
      };
    }

    return {
      ok: true,
      statusCode: 200,
      checkoutUrl: session.url,
      sessionId: session.sessionId,
      dollars: amount.dollars,
      credits: amount.credits,
    };
  } catch {
    return {
      ok: false,
      statusCode: 502,
      error: "Unable to start Stripe Checkout for top-up credits.",
    };
  }
}
