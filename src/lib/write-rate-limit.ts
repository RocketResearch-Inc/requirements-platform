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
  "ai-spec-assist": { maxRequests: 6, windowMinutes: 60 },
  "ai-pixel-art": { maxRequests: 3, windowMinutes: 60 },
  "ai-spec-monthly": { maxRequests: 12, windowMinutes: 60 * 24 * 30 },
  "ai-pixel-art-monthly": { maxRequests: 2, windowMinutes: 60 * 24 * 30 },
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
}) => Promise<RateLimitDecision | null>;

const checkProductionSharedLimit: SharedWriteRateLimit = async (params) => {
  if (process.env.NODE_ENV !== "production") return null;
  const { getConfig } = await import("./config.ts");
  if (!getConfig().restrictedBeta) return null;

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
  | { ok: true; remaining: number; limit: number; resetAtMs: number }
  | { ok: false; response: Response };

/**
 * Enforces a rolling 30-day per-user quota (keyed strictly by userId, independent of IP)
 * using the shared Postgres counter in production beta or an in-memory sliding window locally.
 */
export async function enforcePerUserMonthlyQuota(
  params: {
    bucket: "ai-spec-monthly" | "ai-pixel-art-monthly";
    userId: string;
    maxRequests: number;
    featureLabel: string;
    nowMs?: number;
  },
  checkSharedLimit: SharedWriteRateLimit = checkProductionSharedLimit,
): Promise<MonthlyQuotaOutcome> {
  const { bucket, userId, featureLabel } = params;
  const limit = Math.max(1, Math.min(60, Math.floor(params.maxRequests)));
  const windowMs = 30 * 24 * 60 * 60 * 1000;
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

  let decision: RateLimitDecision | null;
  try {
    decision = await checkSharedLimit({
      bucket,
      userId,
      clientIp: "account",
      maxRequests: limit,
      windowMs,
      maxKeys: MAX_KEYS_PER_BUCKET,
    });
  } catch {
    return {
      ok: false,
      response: Response.json(
        { error: "Monthly quota checks are temporarily unavailable. Please try again shortly." },
        { status: 503, headers: { ...headers, "Retry-After": "5" } },
      ),
    };
  }

  if (!decision) {
    const cacheKey = `${bucket}:${limit}`;
    let limiter = customQuotaLimiters.get(cacheKey);
    if (!limiter) {
      limiter = new SlidingWindowRateLimiter({ maxRequests: limit, windowMs, maxKeys: MAX_KEYS_PER_BUCKET });
      customQuotaLimiters.set(cacheKey, limiter);
    }
    decision = limiter.check(`${bucket}:${userId}`, params.nowMs);
  }

  if (!decision.allowed) {
    return {
      ok: false,
      response: Response.json(
        {
          error: `Monthly ${featureLabel} allowance reached (${limit} per rolling 30-day period).`,
          quota: { remaining: 0, limit, windowDays: 30 },
        },
        { status: 429, headers: { ...headers, ...buildRateLimitHeaders(decision) } },
      ),
    };
  }

  return {
    ok: true,
    remaining: decision.remaining,
    limit: decision.limit,
    resetAtMs: decision.resetAtMs,
  };
}

