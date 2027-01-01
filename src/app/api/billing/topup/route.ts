import { getCurrentEntitlementUser } from "@/lib/auth";
import {
  createStripeSdkProGateway,
  startDiscoveryTopupCheckout,
  type ProBillingRepository,
} from "@/lib/billing/pro-billing-service";
import { canBuyDiscoveryCredits, loadDiscoveryTopupConfig } from "@/lib/billing/topup-config";
import { getConfig } from "@/lib/config";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { db } from "@/lib/db";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

const prismaTopupBillingRepo: ProBillingRepository = {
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
  const originCheck = validateSameOriginMutation(request);
  if (!originCheck.allowed) {
    return Response.json(
      { error: originCheck.reason },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return Response.json(
      { error: "Sign in to top up discovery credits." },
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
  const topupConfig = loadDiscoveryTopupConfig(process.env, {
    proBillingEnabled: canBuyDiscoveryCredits(config, user),
  });
  if (
    !config.proBillingEnabled ||
    !secretKey ||
    !/^bpc_[A-Za-z0-9_]+$/.test(process.env.STRIPE_PORTAL_CONFIGURATION_ID?.trim() ?? "") ||
    !topupConfig.enabled
  ) {
    return Response.json(
      { error: "Discovery credit top-ups are not enabled on this deployment." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = await readBoundedJsonBody(request, { maxBytes: 4 * 1024 });
  if (!parsed.ok) {
    return Response.json(
      { error: parsed.error },
      { status: parsed.status, headers: NO_STORE_HEADERS },
    );
  }
  const body =
    parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value)
      ? (parsed.value as Record<string, unknown>)
      : {};

  const outcome = await startDiscoveryTopupCheckout({
    user,
    dollars: body.dollars,
    returnPath: body.returnPath,
    config,
    topupConfig,
    repo: prismaTopupBillingRepo,
    gateway: createStripeSdkProGateway(secretKey),
  });

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return Response.json(
    {
      checkoutUrl: outcome.checkoutUrl,
      sessionId: outcome.sessionId,
      dollars: outcome.dollars,
      credits: outcome.credits,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
