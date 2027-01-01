// Kept out of browser-safe validation and configuration imports.
import {
  SlidingWindowRateLimiter, buildRateLimitHeaders, extractClientIp,
  type RateLimitDecision, type TrustedProxyMode, type WriteRateLimitBucket,
} from "./abuse-controls.ts";

const MAX_KEYS_PER_BUCKET = 5000;
const WRITE_LIMITS: Record<WriteRateLimitBucket, { maxRequests: number; windowMinutes: number }> = {
  "project-create": { maxRequests: 15, windowMinutes: 10 },
  "project-edit": { maxRequests: 30, windowMinutes: 10 },
  "project-star": { maxRequests: 60, windowMinutes: 10 },
  "project-featured": { maxRequests: 15, windowMinutes: 10 },
  "image-upload": { maxRequests: 20, windowMinutes: 10 },
  "project-vote": { maxRequests: 60, windowMinutes: 10 },
  "project-comment": { maxRequests: 40, windowMinutes: 10 },
  "project-claim": { maxRequests: 30, windowMinutes: 10 },
  "project-alternative": { maxRequests: 30, windowMinutes: 10 },
  "solution-submit": { maxRequests: 20, windowMinutes: 10 },
  "solution-revise": { maxRequests: 30, windowMinutes: 10 },
  "solution-evaluate": { maxRequests: 30, windowMinutes: 10 },
  "solution-comment": { maxRequests: 40, windowMinutes: 10 },
  "invite-claim": { maxRequests: 12, windowMinutes: 10 },
  "invite-create": { maxRequests: 30, windowMinutes: 10 },
  "invite-revoke": { maxRequests: 30, windowMinutes: 10 },
  "pledge-create": { maxRequests: 20, windowMinutes: 10 },
  "pledge-transition": { maxRequests: 30, windowMinutes: 10 },
  "moderation-action": { maxRequests: 60, windowMinutes: 10 },
  "abuse-report": { maxRequests: 10, windowMinutes: 15 },
  "account-preferences": { maxRequests: 40, windowMinutes: 10 },
  "saved-filter": { maxRequests: 30, windowMinutes: 10 },
  "billing-checkout": { maxRequests: 10, windowMinutes: 15 },
  "billing-portal": { maxRequests: 15, windowMinutes: 15 },
  "device-start": { maxRequests: 30, windowMinutes: 15 },
  "device-address": { maxRequests: 3, windowMinutes: 15 },
  "device-check": { maxRequests: 60, windowMinutes: 10 },
  "device-confirm": { maxRequests: 60, windowMinutes: 10 },
  "email-register": { maxRequests: 8, windowMinutes: 15 },
  "email-login": { maxRequests: 15, windowMinutes: 15 },
  "email-forgot-password": { maxRequests: 6, windowMinutes: 15 },
  "email-reset-password": { maxRequests: 8, windowMinutes: 15 },
  "ai-spec-assist": { maxRequests: 12, windowMinutes: 60 },
  "ai-pixel-art": { maxRequests: 10, windowMinutes: 60 },
  "ai-spec-daily": { maxRequests: 24, windowMinutes: 1440 },
  "ai-art-daily": { maxRequests: 6, windowMinutes: 1440 },
  "ai-spec-monthly": { maxRequests: 12, windowMinutes: 60 * 24 * 30 },
  "ai-pixel-art-monthly": { maxRequests: 2, windowMinutes: 60 * 24 * 30 },
  "ai-discovery": { maxRequests: 10, windowMinutes: 60 },
  "ai-discovery-daily": { maxRequests: 12, windowMinutes: 1440 },
  "ai-discovery-monthly": { maxRequests: 8, windowMinutes: 60 * 24 * 30 },
};
const localLimiters = new Map<WriteRateLimitBucket, SlidingWindowRateLimiter>();
const customQuotaLimiters = new Map<string, SlidingWindowRateLimiter>();

type SharedWriteRateLimit = (params: {
  bucket: WriteRateLimitBucket;
  userId: string;
  clientIp: string;
  maxRequests: number;
  windowMs: number;
  maxKeys: number;
}) => Promise<(RateLimitDecision & { release?: () => Promise<void> }) | null>;

const checkProductionSharedLimit: SharedWriteRateLimit = async (params) => {
  if (process.env.NODE_ENV !== "production") return null;
  const { getConfig } = await import("./config.ts");
  if (!getConfig().restrictedBeta && !params.bucket.startsWith("ai-")) return null;

  const { checkPostgresWriteRateLimit } = await import("./shared-write-rate-limit.ts");
  const { db } = await import("./db.ts");
  return checkPostgresWriteRateLimit(db, process.env.AUTH_SECRET?.trim(), params);
};

/** Returns a 429 when the quota is exceeded or a 503 when the required store is unavailable. */
export async function enforceWriteRateLimit(
  params: {
    bucket: WriteRateLimitBucket;
    request: Pick<Request, "headers">;
    userId: string;
    trustedProxyMode: TrustedProxyMode;
    nowMs?: number;
  },
  checkSharedLimit: SharedWriteRateLimit = checkProductionSharedLimit,
): Promise<Response | null> {
  const { bucket, userId } = params;
  const clientIp = extractClientIp(params.request.headers, params.trustedProxyMode);
  const { maxRequests, windowMinutes } = WRITE_LIMITS[bucket];
  const windowMs = windowMinutes * 60 * 1000;
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  let decision: RateLimitDecision | null;
  try {
    decision = await checkSharedLimit({ bucket, userId, clientIp, maxRequests, windowMs, maxKeys: MAX_KEYS_PER_BUCKET });
  } catch {
    return Response.json(
      { error: "Write limits are temporarily unavailable. Please try again shortly." },
      { status: 503, headers: { ...headers, "Retry-After": "5" } },
    );
  }

  if (!decision) {
    let limiter = localLimiters.get(bucket);
    if (!limiter) {
      limiter = new SlidingWindowRateLimiter({ maxRequests, windowMs, maxKeys: MAX_KEYS_PER_BUCKET });
      localLimiters.set(bucket, limiter);
    }
    decision = limiter.check(`${bucket}:${userId}:${clientIp}`, params.nowMs);
  }
  if (decision.allowed) return null;

  return Response.json(
    { error: "Too many requests. Please wait a moment and try again." },
    { status: 429, headers: { ...headers, ...buildRateLimitHeaders(decision) } },
  );
}

export type MonthlyQuotaOutcome =
  | { ok: true; remaining: number; limit: number; resetAtMs: number; release: () => Promise<void> }
  | { ok: false; response: Response };

/**
 * Enforces a rolling 30-day per-user quota (keyed strictly by userId, independent of IP)
 * using the shared Postgres counter in production beta or an in-memory sliding window locally.
 */
export async function enforcePerUserMonthlyQuota(
  params: {
    bucket: "ai-spec-monthly" | "ai-pixel-art-monthly" | "ai-discovery-monthly";
    userId: string;
    maxRequests: number;
    featureLabel: string;
    dailyAttempts?: number;
    nowMs?: number;
  },
  checkSharedLimit: SharedWriteRateLimit = checkProductionSharedLimit,
): Promise<MonthlyQuotaOutcome> {
  const { bucket, userId, featureLabel } = params;
  const limit = Math.max(1, Math.min(60, Math.floor(params.maxRequests)));
  const windowMs = 30 * 24 * 60 * 60 * 1000;
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

  const unavailable = (): MonthlyQuotaOutcome => ({
    ok: false, response: Response.json({ error: "AI quota checks are temporarily unavailable." },
      { status: 503, headers: { ...headers, "Retry-After": "5" } }),
  });
  const now = params.nowMs ?? Date.now();
  const localKey = bucket + ":" + userId;
  let decision;
  let undo: (() => Promise<void>) | undefined;
  try {
    decision = await checkSharedLimit({
      bucket, userId, clientIp: "account", maxRequests: limit, windowMs, maxKeys: MAX_KEYS_PER_BUCKET,
    });
    if (decision) {
      undo = decision.release;
    } else {
      const local = quotaLimiter(bucket, limit, windowMs);
      decision = local.check(localKey, now);
      undo = async () => local.release(localKey, now);
    }
  } catch {
    return unavailable();
  }
  if (!decision.allowed) {
    return {
      ok: false,
      response: Response.json({
        error: decision.saturated ? "AI capacity temporarily unavailable." :
          `Monthly ${featureLabel} allowance reached (${limit} per rolling 30-day period).`,
        ...(decision.saturated
          ? {}
          : {
              scope: "personal",
              quota: {
                remaining: 0,
                limit,
                windowDays: 30,
                resetAt: new Date(decision.resetAtMs).toISOString(),
              },
            }),
      }, { status: decision.saturated ? 503 : 429, headers: { ...headers, ...buildRateLimitHeaders(decision) } }),
    };
  }
  if (!undo) return unavailable();
  const refund = undo;
  let released: Promise<void> | undefined;
  const release = () => released ??= refund();

  // The deployment cap counts all dispatched attempts, even when the provider
  // fails. Charge it only after admission to the member's rolling allowance.
  const daily =
    bucket === "ai-spec-monthly"
      ? "ai-spec-daily"
      : bucket === "ai-discovery-monthly"
        ? "ai-discovery-daily"
        : "ai-art-daily";
  const maxRequests = params.dailyAttempts ?? WRITE_LIMITS[daily].maxRequests;
  const day = 86_400_000;
  try {
    if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 60) throw new Error("Invalid daily cap");
    const global = await checkSharedLimit({
      bucket: daily, userId: "deployment", clientIp: "all", maxRequests, windowMs: day, maxKeys: MAX_KEYS_PER_BUCKET,
    }) ?? quotaLimiter(daily, maxRequests, day).check(daily, now);
    if (!global.allowed) {
      await release();
      return {
        ok: false,
        response: Response.json(
          {
            error: "Shared daily AI capacity reached. Your personal allowance was not charged. Try again after the next reset.",
            scope: "shared",
            sharedQuota: {
              remaining: 0,
              limit: maxRequests,
              resetAt: new Date(global.resetAtMs).toISOString(),
            },
          },
          { status: 429, headers: { ...headers, ...buildRateLimitHeaders(global) } },
        ),
      };
    }
  } catch {
    await release().catch(() => {});
    return unavailable();
  }
  return { ok: true, remaining: decision.remaining, limit, resetAtMs: decision.resetAtMs, release };
}

export type SharedDailyCapOutcome =
  | { ok: true; remaining: number; limit: number; resetAtMs: number }
  | { ok: false; response: Response };

/**
 * Enforces the shared 24-hour deployment capacity cap for AI operations
 * (used when a member spends non-expiring bonus top-up credits after their
 * rolling 30-day allowance is exhausted).
 */
export async function consumeSharedDailyCap(
  params: {
    bucket: "ai-spec-daily" | "ai-discovery-daily" | "ai-art-daily";
    dailyAttempts?: number;
    nowMs?: number;
  },
  checkSharedLimit: SharedWriteRateLimit = checkProductionSharedLimit,
): Promise<SharedDailyCapOutcome> {
  const { bucket } = params;
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };
  const maxRequests = params.dailyAttempts ?? WRITE_LIMITS[bucket].maxRequests;
  const now = params.nowMs ?? Date.now();
  const day = 86_400_000;
  try {
    if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 60) {
      throw new Error("Invalid daily cap");
    }
    const global =
      (await checkSharedLimit({
        bucket,
        userId: "deployment",
        clientIp: "all",
        maxRequests,
        windowMs: day,
        maxKeys: MAX_KEYS_PER_BUCKET,
      })) ?? quotaLimiter(bucket, maxRequests, day).check(bucket, now);
    if (!global.allowed) {
      return {
        ok: false,
        response: Response.json(
          {
            error:
              "Shared daily AI capacity reached. Your personal allowance and bonus credits were not charged. Try again after the next reset.",
            scope: "shared",
            sharedQuota: {
              remaining: 0,
              limit: maxRequests,
              resetAt: new Date(global.resetAtMs).toISOString(),
            },
          },
          { status: 429, headers: { ...headers, ...buildRateLimitHeaders(global) } },
        ),
      };
    }
    return { ok: true, remaining: global.remaining, limit: maxRequests, resetAtMs: global.resetAtMs };
  } catch {
    return {
      ok: false,
      response: Response.json(
        { error: "AI quota checks are temporarily unavailable." },
        { status: 503, headers: { ...headers, "Retry-After": "5" } },
      ),
    };
  }
}

export interface PeekedQuotaSnapshot {
  personal: { remaining: number; limit: number; windowDays: number; resetAt?: string };
  shared: { remaining: number; limit: number; resetAt?: string };
}

type SharedQuotaPeeker = (params: {
  bucket: WriteRateLimitBucket;
  userId: string;
  clientIp: string;
  maxRequests: number;
  windowMs: number;
  nowMs: number;
}) => Promise<{ remaining: number; limit: number; resetAtMs: number | null } | null>;

const peekProductionSharedLimit: SharedQuotaPeeker = async (params) => {
  if (process.env.NODE_ENV !== "production") return null;
  const { getConfig } = await import("./config.ts");
  if (!getConfig().restrictedBeta && !params.bucket.startsWith("ai-")) return null;
  const { peekPostgresWriteRateLimit } = await import("./shared-write-rate-limit.ts");
  const { db } = await import("./db.ts");
  return peekPostgresWriteRateLimit(db, process.env.AUTH_SECRET?.trim(), params);
};

/**
 * Read-only inspection of a member's rolling 30-day allowance and the shared
 * daily deployment cap without consuming a credit.
 */
export async function peekPerUserMonthlyQuota(
  params: {
    bucket: "ai-spec-monthly" | "ai-pixel-art-monthly" | "ai-discovery-monthly";
    userId: string;
    maxRequests: number;
    dailyAttempts?: number;
    nowMs?: number;
  },
  peekSharedLimit: SharedQuotaPeeker = peekProductionSharedLimit,
): Promise<PeekedQuotaSnapshot> {
  const { bucket, userId } = params;
  const limit = Math.max(1, Math.min(60, Math.floor(params.maxRequests)));
  const windowMs = 30 * 24 * 60 * 60 * 1000;
  const nowMs = params.nowMs ?? Date.now();
  const daily =
    bucket === "ai-spec-monthly"
      ? "ai-spec-daily"
      : bucket === "ai-discovery-monthly"
        ? "ai-discovery-daily"
        : "ai-art-daily";
  const dailyLimit = params.dailyAttempts ?? WRITE_LIMITS[daily].maxRequests;
  const dayMs = 86_400_000;

  const personalRes =
    (await peekSharedLimit({
      bucket,
      userId,
      clientIp: "account",
      maxRequests: limit,
      windowMs,
      nowMs,
    })) ?? quotaLimiter(bucket, limit, windowMs).peek(`${bucket}:${userId}`, nowMs);

  const sharedRes =
    (await peekSharedLimit({
      bucket: daily,
      userId: "deployment",
      clientIp: "all",
      maxRequests: dailyLimit,
      windowMs: dayMs,
      nowMs,
    })) ?? quotaLimiter(daily, dailyLimit, dayMs).peek(daily, nowMs);

  return {
    personal: {
      remaining: personalRes.remaining,
      limit,
      windowDays: 30,
      ...(personalRes.resetAtMs ? { resetAt: new Date(personalRes.resetAtMs).toISOString() } : {}),
    },
    shared: {
      remaining: sharedRes.remaining,
      limit: dailyLimit,
      ...(sharedRes.resetAtMs ? { resetAt: new Date(sharedRes.resetAtMs).toISOString() } : {}),
    },
  };
}

function quotaLimiter(bucket: string, maxRequests: number, windowMs: number) {
  const key = bucket + ":" + maxRequests;
  let limiter = customQuotaLimiters.get(key);
  if (!limiter) {
    limiter = new SlidingWindowRateLimiter({ maxRequests, windowMs, maxKeys: MAX_KEYS_PER_BUCKET });
    customQuotaLimiters.set(key, limiter);
  }
  return limiter;
}
