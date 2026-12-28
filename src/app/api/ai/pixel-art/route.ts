import { canAccessAiPilot } from "@/lib/ai/pilot";
import { NextResponse } from "next/server";
import { loadAiAssistConfig } from "@/lib/ai/config";
import { generateProjectPixelArt } from "@/lib/ai/service";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforcePerUserMonthlyQuota, enforceWriteRateLimit } from "@/lib/write-rate-limit";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
};

export async function POST(request: Request) {
  const originCheck = validateSameOriginMutation(request);
  if (!originCheck.allowed) {
    return NextResponse.json({ error: originCheck.reason }, { status: 403, headers: NO_STORE_HEADERS });
  }

  const config = getConfig();
  if (config.allowReadOnlyPreview) {
    return NextResponse.json(
      { error: "AI 8-bit art generation is unavailable in read-only preview mode." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (!config.aiPixelArtEnabled) {
    return NextResponse.json({ error: "Generation is disabled." }, { status: 503, headers: NO_STORE_HEADERS });
  }
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to generate 8-bit project art." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  if (!canAccessAiPilot(user)) {
    return NextResponse.json({ error: "Generation is unavailable for this account." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const rateLimited = await enforceWriteRateLimit({
    bucket: "ai-pixel-art",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (rateLimited) return rateLimited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 8 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status, headers: NO_STORE_HEADERS });
  }

  const aiConfig = loadAiAssistConfig(process.env, { allowReadOnlyPreview: config.allowReadOnlyPreview });
  const outcome = await generateProjectPixelArt({
    user,
    rawBody: parsed.value,
    config,
    aiConfig,
    consumeQuota: async () => {
      const monthly = await enforcePerUserMonthlyQuota({
        bucket: "ai-pixel-art-monthly",
        userId: user.id,
        maxRequests: aiConfig.pixelArtMonthlyLimit,
        dailyAttempts: aiConfig.artDailyAttempts,
        featureLabel: "8-bit art",
      });
      if (!monthly.ok) {
        const body = (await monthly.response.json().catch(() => ({}))) as {
          error?: string;
          quota?: { remaining: number; limit: number; windowDays: number; resetAt?: string };
        };
        return {
          ok: false,
          statusCode: monthly.response.status === 503 ? 503 : 429,
          error: body.error ?? `Monthly 8-bit art allowance reached (${aiConfig.pixelArtMonthlyLimit} per 30 days).`,
          quota: body.quota,
        };
      }
      return {
        ok: true,
        release: monthly.release,
        quota: {
          remaining: monthly.remaining,
          limit: monthly.limit,
          windowDays: 30,
          resetAt: new Date(monthly.resetAtMs).toISOString(),
        },
      };
    },
  });

  if (!outcome.ok) {
    return NextResponse.json(
      {
        error: outcome.error,
        ...(outcome.upgradeRequired ? { upgradeRequired: true } : {}),
        ...(outcome.quota ? { quota: outcome.quota } : {}),
      },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { image: outcome.image, ...(outcome.quota ? { quota: outcome.quota } : {}) },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
