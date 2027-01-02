/**
 * Opt-in, deploy-configurable variable-amount AI discovery credit top-ups.
 *
 * Uses a single Stripe $1.00 one-time unit price (`STRIPE_TOPUP_UNIT_PRICE_ID`)
 * with integer whole-dollar quantity (`minDollars`..`maxDollars`, default $5..$100)
 * so members can choose any whole-dollar top-up amount at 10 credits/$1 (default)
 * without using unverified dynamic `price_data`.
 */

import { canAccessAiPilot } from "../ai/pilot.ts";
import { isProMemberActive, type EntitlementUser } from "../entitlements.ts";

/** Never sell credits to a member who cannot use discovery on this deployment. */
export function canBuyDiscoveryCredits(
  config: { aiDiscoveryEnabled: boolean; allowReadOnlyPreview: boolean; proBillingEnabled: boolean },
  user: EntitlementUser | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return config.proBillingEnabled && config.aiDiscoveryEnabled && !config.allowReadOnlyPreview &&
    Boolean(user?.emailVerified) && isProMemberActive(user) && canAccessAiPilot(user, env);
}

export interface DiscoveryTopupConfig {
  /** Whether UI purchase controls and new Checkout sessions are enabled (requires explicit sales flag). */
  enabled: boolean;
  /** Explicit alias for `enabled`: gates UI and new top-up Checkout creation (default OFF). */
  salesEnabled: boolean;
  /** Whether server webhooks should still verify and fulfill in-flight paid top-up sessions. */
  fulfillmentEnabled: boolean;
  unitPriceId: string | null;
  creditsPerDollar: number;
  minDollars: number;
  maxDollars: number;
}

export interface PublicDiscoveryTopupConfig {
  enabled: boolean;
  creditsPerDollar: number;
  minDollars: number;
  maxDollars: number;
}

function parseOptInBoolean(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function parseBoundedInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!raw?.trim() || !/^\d+$/.test(raw.trim())) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

export function isValidStripePriceId(raw: string | null | undefined): raw is string {
  return typeof raw === "string" && /^price_[A-Za-z0-9_]+$/.test(raw.trim());
}

export function loadDiscoveryTopupConfig(
  env: Record<string, string | undefined> = process.env,
  options?: { proBillingEnabled?: boolean },
): DiscoveryTopupConfig {
  const proBillingEnabled =
    options?.proBillingEnabled ??
    (env.BILLING_PROVIDER?.trim().toLowerCase() === "stripe" &&
      env.LIVE_BILLING_ENABLED?.trim().toLowerCase() === "true");
  const rawPriceId = env.STRIPE_TOPUP_UNIT_PRICE_ID?.trim() || null;
  const unitPriceId = isValidStripePriceId(rawPriceId) ? rawPriceId : null;
  const fulfillmentEnabled = Boolean(proBillingEnabled && unitPriceId);
  const salesEnabled = Boolean(fulfillmentEnabled && parseOptInBoolean(env.AI_DISCOVERY_TOPUP_SALES_ENABLED));
  const creditsPerDollar = parseBoundedInt(env.AI_DISCOVERY_TOPUP_CREDITS_PER_DOLLAR, 10, 1, 100);
  const minDollars = parseBoundedInt(env.AI_DISCOVERY_TOPUP_MIN_DOLLARS, 5, 5, 100);
  const maxDollars = parseBoundedInt(env.AI_DISCOVERY_TOPUP_MAX_DOLLARS, 100, minDollars, 100);

  return {
    enabled: salesEnabled,
    salesEnabled,
    fulfillmentEnabled,
    unitPriceId,
    creditsPerDollar,
    minDollars,
    maxDollars,
  };
}

export function toPublicTopupConfig(cfg: DiscoveryTopupConfig): PublicDiscoveryTopupConfig {
  return {
    enabled: cfg.enabled,
    creditsPerDollar: cfg.creditsPerDollar,
    minDollars: cfg.minDollars,
    maxDollars: cfg.maxDollars,
  };
}

export type ValidateTopupAmountResult =
  | { ok: true; dollars: number; amountCents: number; credits: number }
  | { ok: false; error: string };

export function validateTopupDollarAmount(
  rawDollars: unknown,
  cfg: Pick<DiscoveryTopupConfig, "minDollars" | "maxDollars" | "creditsPerDollar">,
): ValidateTopupAmountResult {
  const num =
    typeof rawDollars === "number"
      ? rawDollars
      : typeof rawDollars === "string" && /^\d+$/.test(rawDollars.trim())
        ? Number.parseInt(rawDollars.trim(), 10)
        : Number.NaN;

  if (!Number.isSafeInteger(num) || num < cfg.minDollars || num > cfg.maxDollars) {
    return {
      ok: false,
      error: `Choose a whole-dollar top-up amount between $${cfg.minDollars} and $${cfg.maxDollars}.`,
    };
  }
  return {
    ok: true,
    dollars: num,
    amountCents: num * 100,
    credits: num * cfg.creditsPerDollar,
  };
}
