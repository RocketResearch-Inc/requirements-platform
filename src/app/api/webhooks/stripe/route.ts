/**
 * Unconditionally disabled Stripe webhook route for the current no-spend phase.
 *
 * Even if BILLING_PROVIDER, LIVE_BILLING_ENABLED, or STRIPE_WEBHOOK_SECRET happen
 * to be populated in the environment, this HTTP endpoint remains unconditionally
 * closed (503). Reopening this route is a separate, explicit later decision after
 * ordering/reconciliation, payment binding, Stripe SDK signature parity, pricing,
 * refund/dispute policy, and custody/legal review are resolved.
 *
 * The transactional processor (`src/lib/billing/stripe-webhook.ts` +
 * `src/lib/billing/stripe-webhook-prisma.ts`) is exercised strictly via isolated
 * synthetic tests.
 */

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
} as const;

export async function POST() {
  return Response.json(
    {
      error:
        "Live Stripe webhooks are unconditionally disabled pending explicit approval, reconciliation/dispute policy, and SDK signature parity review.",
    },
    { status: 503, headers: NO_STORE_HEADERS },
  );
}
