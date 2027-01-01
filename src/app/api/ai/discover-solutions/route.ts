import { NextResponse } from "next/server";
import { loadAiAssistConfig } from "@/lib/ai/config";
import { loadAiDiscoveryConfig } from "@/lib/ai/discovery-config";
import {
  createPrismaDiscoveryCreditRepo,
  reserveDiscoveryAllowance,
} from "@/lib/ai/discovery-credits";
import { discoverExternalAlternativeSolutions } from "@/lib/ai/discovery-service";
import { canAccessAiPilot } from "@/lib/ai/pilot";
import { canBuyDiscoveryCredits, loadDiscoveryTopupConfig, toPublicTopupConfig } from "@/lib/billing/topup-config";
import { isProMemberActive } from "@/lib/entitlements";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { checkPostgresWriteRateLimit } from "@/lib/shared-write-rate-limit";
import { db } from "@/lib/db";
import { publicFeedWhere } from "@/lib/feed-selection";
import { getConfig } from "@/lib/config";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { readBoundedJsonBody } from "@/lib/request-body";
import {
  consumeSharedDailyCap,
  enforcePerUserMonthlyQuota,
  enforceWriteRateLimit,
  peekPerUserMonthlyQuota,
} from "@/lib/write-rate-limit";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  Vary: "Cookie",
};

/**
 * Read-only allowance check for signed-in members so the Spec Builder can
 * display remaining personal and shared discovery capacity without spending a credit.
 */
export async function GET() {
  const config = getConfig();
  if (config.allowReadOnlyPreview || !config.aiDiscoveryEnabled) {
    return NextResponse.json(
      { error: "External solution discovery is unavailable." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to view discovery allowance." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!canAccessAiPilot(user)) {
    return NextResponse.json(
      { error: "External solution discovery is unavailable for this account." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  const aiConfig = loadAiAssistConfig(process.env, {
    allowReadOnlyPreview: config.allowReadOnlyPreview,
  });
  const discoveryConfig = loadAiDiscoveryConfig(process.env, {
    allowReadOnlyPreview: config.allowReadOnlyPreview,
    aiConfig,
  });
  if (!discoveryConfig.enabled) {
    return NextResponse.json(
      { error: "External solution discovery is disabled." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (discoveryConfig.requirePro && !isProMemberActive(user)) {
    return NextResponse.json(
      { error: "Pro membership required." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }
  try {
    const snap = await peekPerUserMonthlyQuota({
      bucket: "ai-discovery-monthly",
      userId: user.id,
      maxRequests: discoveryConfig.monthlyLimit,
      dailyAttempts: discoveryConfig.dailyAttempts,
    });
    const creditRepo = createPrismaDiscoveryCreditRepo(db);
    const bonusCredits = await creditRepo.getBonusCredits(user.id);
    const topupConfig = loadDiscoveryTopupConfig(process.env, {
      proBillingEnabled: canBuyDiscoveryCredits(config, user),
    });
    return NextResponse.json(
      {
        quota: snap.personal,
        sharedQuota: snap.shared,
        bonusCredits,
        topup: toPublicTopupConfig(topupConfig),
      },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  } catch {
    return NextResponse.json(
      { error: "Could not read discovery allowance right now." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
}

export async function POST(request: Request) {
  const originCheck = validateSameOriginMutation(request);
  if (!originCheck.allowed) {
    return NextResponse.json(
      { error: originCheck.reason },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const config = getConfig();
  if (config.allowReadOnlyPreview) {
    return NextResponse.json(
      { error: "External solution discovery is unavailable in read-only preview mode." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }
  if (!config.aiDiscoveryEnabled) {
    return NextResponse.json(
      { error: "External solution discovery is disabled." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to run external solution discovery." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  if (!canAccessAiPilot(user)) {
    return NextResponse.json(
      { error: "External solution discovery is unavailable for this account." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const rateLimited = await enforceWriteRateLimit({
    bucket: "ai-discovery",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (rateLimited) return rateLimited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 24 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: parsed.status, headers: NO_STORE_HEADERS },
    );
  }

  const aiConfig = loadAiAssistConfig(process.env, {
    allowReadOnlyPreview: config.allowReadOnlyPreview,
  });
  const discoveryConfig = loadAiDiscoveryConfig(process.env, {
    allowReadOnlyPreview: config.allowReadOnlyPreview,
    aiConfig,
  });

  let rawBody = parsed.value;
  if (rawBody && typeof rawBody === "object" && "projectSlug" in rawBody) {
    // Never forward a stale client snapshot if a project became private or unpublished.
    const slug = rawBody.projectSlug;
    const project = typeof slug === "string" && slug.length <= 80 && slug
      ? await db.project.findUnique({
          where: { slug, ...publicFeedWhere },
          select: {
            title: true, description: true, deliverable: true, visibility: true, tags: true,
            requirements: { orderBy: { order: "asc" }, select: { title: true, priority: true } },
            alternatives: { take: 12, select: { name: true } },
          },
        })
      : null;
    if (!project) {
      return NextResponse.json({ error: "Public project unavailable." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    rawBody = { ...project, existingCandidateNames: project.alternatives.map(item => item.name) };
  }
  const creditRepo = createPrismaDiscoveryCreditRepo(db);
  const topupConfig = loadDiscoveryTopupConfig(process.env, {
    proBillingEnabled: canBuyDiscoveryCredits(config, user),
  });
  let quotaBlockMeta: {
    scope?: "personal" | "shared";
    sharedQuota?: { remaining: number; limit: number; resetAt?: string };
    bonusCredits?: number;
  } = {};
  const outcome = await discoverExternalAlternativeSolutions({
    user,
    rawBody,
    config,
    aiConfig,
    discoveryConfig,
    consumeQuota: async () => {
      const reserved = await reserveDiscoveryAllowance({
        userId: user.id,
        monthlyLimit: discoveryConfig.monthlyLimit,
        dailyAttempts: discoveryConfig.dailyAttempts,
        enforceMonthly: () =>
          enforcePerUserMonthlyQuota({
            bucket: "ai-discovery-monthly",
            userId: user.id,
            maxRequests: discoveryConfig.monthlyLimit,
            dailyAttempts: discoveryConfig.dailyAttempts,
            featureLabel: "External Solution Discovery",
          }),
        enforceSharedDaily: (tx) =>
          consumeSharedDailyCap(
            { bucket: "ai-discovery-daily", dailyAttempts: discoveryConfig.dailyAttempts },
            process.env.NODE_ENV === "production"
              ? (params) => checkPostgresWriteRateLimit(tx, process.env.AUTH_SECRET?.trim(), params)
              : undefined,
          ),
        creditRepo,
      });
      if (!reserved.ok) {
        quotaBlockMeta = {
          ...(reserved.scope ? { scope: reserved.scope } : {}),
          ...(reserved.sharedQuota ? { sharedQuota: reserved.sharedQuota } : {}),
          ...(typeof reserved.bonusCredits === "number" ? { bonusCredits: reserved.bonusCredits } : {}),
        };
        return {
          ok: false,
          statusCode: reserved.statusCode,
          error: reserved.error,
          quota: reserved.quota,
        };
      }
      return {
        ok: true,
        release: reserved.release,
        quota: reserved.quota,
      };
    },
  });

  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: outcome.error,
        ...(outcome.upgradeRequired ? { upgradeRequired: true } : {}),
        ...(outcome.quota ? { quota: outcome.quota } : {}),
        ...(quotaBlockMeta.scope ? { scope: quotaBlockMeta.scope } : {}),
        ...(quotaBlockMeta.sharedQuota ? { sharedQuota: quotaBlockMeta.sharedQuota } : {}),
        ...(typeof quotaBlockMeta.bonusCredits === "number"
          ? { bonusCredits: quotaBlockMeta.bonusCredits }
          : {}),
        topup: toPublicTopupConfig(topupConfig),
      },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  const snapshot = await peekPerUserMonthlyQuota({
    bucket: "ai-discovery-monthly",
    userId: user.id,
    maxRequests: discoveryConfig.monthlyLimit,
    dailyAttempts: discoveryConfig.dailyAttempts,
  }).catch(() => null);
  const bonusCredits = await creditRepo.getBonusCredits(user.id).catch(() => null);

  return NextResponse.json(
    {
      candidates: outcome.candidates,
      groundingUrls: outcome.groundingUrls,
      groundedAnswer: outcome.groundedAnswer,
      provider: outcome.provider,
      processorLabel: outcome.processorLabel,
      transientOnly: outcome.transientOnly,
      ...(snapshot ? { quota: snapshot.personal, sharedQuota: snapshot.shared }
        : outcome.quota ? { quota: outcome.quota } : {}),
      ...(typeof bonusCredits === "number" ? { bonusCredits } : {}),
      topup: toPublicTopupConfig(topupConfig),
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
