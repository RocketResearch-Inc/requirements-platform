import { getCurrentEntitlementUser } from "@/lib/auth";
import {
  createStripeSdkProGateway,
  startProCheckout,
  type ProBillingRepository,
} from "@/lib/billing/pro-billing-service";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

const prismaProBillingRepo: ProBillingRepository = {
  async findBillingUser(userId) {
    return db.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, stripeCustomerId: true },
    });
  },
  async saveStripeCustomerId(userId, stripeCustomerId) {
    const saved = await db.user.updateMany({
      where: { id: userId, stripeCustomerId: null },
      data: { stripeCustomerId },
    });
    if (saved.count === 1) return stripeCustomerId;
    const current = await db.user.findUnique({
      where: { id: userId },
      select: { stripeCustomerId: true },
    });
    if (current?.stripeCustomerId) return current.stripeCustomerId;
    throw new Error("Customer binding changed.");
  },
};

export async function POST(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json(
      { error: "Sign in to upgrade to Pro Membership." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const limited = await enforceWriteRateLimit({
    bucket: "billing-checkout",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const secretKey = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  if (!config.proBillingEnabled || !secretKey ||
      !/^bpc_[A-Za-z0-9_]+$/.test(process.env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() ?? "")) {
    return Response.json(
      { error: "Live Pro Membership checkout is not enabled on this deployment." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const outcome = await startProCheckout({
    user,
    config,
    proPriceId: process.env.STRIPE_PRO_PRICE_ID,
    repo: prismaProBillingRepo,
    gateway: createStripeSdkProGateway(secretKey),
  });

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return Response.json(
    { checkoutUrl: outcome.checkoutUrl, sessionId: outcome.sessionId },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
