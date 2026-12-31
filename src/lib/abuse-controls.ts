/**
 * Trusted proxy IP extraction, bounded single-process sliding-window rate limiting,
 * and abuse-report validation helpers.
 *
 * SECURITY & OPERATIONAL CAVEATS:
 * - `SlidingWindowRateLimiter` is SINGLE-PROCESS IN-MEMORY ONLY, NOT a distributed
 *   production rate limit across horizontally scaled replicas or process restarts.
 * - At capacity (`maxKeys`), ONLY stale/expired entries are reclaimed. Active
 *   counters are NEVER evicted (preventing key-churn quota resets); if capacity
 *   remains full of active keys, new unknown keys fail closed (`allowed: false`,
 *   `saturated: true`) until active windows expire. Availability trade-off:
 *   under a high-cardinality flood, legitimate new keys can receive `429` until
 *   edge WAF rate limiting (e.g., Cloudflare WAF) absorbs the flood.
 * - Proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`) are ONLY safe to trust
 *   when the origin is network-protected from direct client access (origin
 *   firewall / Authenticated Origin Pulls) and the proxy overwrites/appends them.
 */

export type TrustedProxyMode = "none" | "cloudflare" | "reverse-proxy";

const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6_REGEX = /^[0-9a-fA-F:]{2,45}$/;

export function isPlausibleIpAddress(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const candidate = raw.trim();
  if (!candidate || candidate.length > 45) return false;
  if (IPV4_REGEX.test(candidate)) return true;
  if (candidate.includes(":") && IPV6_REGEX.test(candidate)) return true;
  return false;
}

export function parseTrustedProxyMode(raw: string | undefined): TrustedProxyMode {
  const normalized = (raw ?? "none").trim().toLowerCase();
  if (normalized === "none" || normalized === "cloudflare" || normalized === "reverse-proxy") {
    return normalized;
  }
  throw new Error(
    `Invalid TRUSTED_PROXY_MODE "${raw}". Expected "none", "cloudflare", or "reverse-proxy".`,
  );
}

/**
 * Extracts a client IP ONLY from headers trusted under the configured proxy topology.
 * - `none`: ignores `CF-Connecting-IP` and `X-Forwarded-For` completely.
 * - `cloudflare`: trusts `CF-Connecting-IP` (valid ONLY when origin blocks direct internet access).
 * - `reverse-proxy`: trusts ONLY the right-most hop in `X-Forwarded-For` appended by the immediate
 *   trusted proxy (which must overwrite/append the peer IP on every request and block direct origin access).
 */
export function extractClientIp(
  headers: Pick<Headers, "get">,
  mode: TrustedProxyMode = "none",
): string {
  if (mode === "none") {
    return "direct";
  }

  if (mode === "cloudflare") {
    const cfIp = headers.get("cf-connecting-ip")?.trim();
    if (isPlausibleIpAddress(cfIp)) return cfIp!;
    return "unknown";
  }

  // mode === "reverse-proxy": take ONLY the right-most hop appended by the trusted proxy.
  const xff = headers.get("x-forwarded-for");
  if (xff) {
    const hops = xff
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    const rightmost = hops[hops.length - 1];
    if (isPlausibleIpAddress(rightmost)) return rightmost;
  }

  return "unknown";
}

export interface RateLimitDecision {
  allowed: boolean;
  saturated: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  check(key: string, nowMs?: number): RateLimitDecision;
}

export interface SlidingWindowRateLimiterOptions {
  maxRequests: number;
  windowMs: number;
  /** Hard cap on tracked distinct active keys to prevent unbounded memory growth. */
  maxKeys?: number;
}

export class SlidingWindowRateLimiter implements RateLimiter {
  private readonly maxRequests: number;
  private readonly windowMs: number;
  private readonly maxKeys: number;
  private readonly hits = new Map<string, number[]>();

  constructor(options: SlidingWindowRateLimiterOptions) {
    if (options.maxRequests < 1 || options.windowMs < 1000) {
      throw new Error("Rate limiter requires maxRequests >= 1 and windowMs >= 1000.");
    }
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
    this.maxKeys = options.maxKeys ?? 5000;
  }

  get activeKeyCount(): number {
    return this.hits.size;
  }

  peek(key: string, nowMs = Date.now()): { remaining: number; limit: number; resetAtMs: number | null } {
    const cutoff = nowMs - this.windowMs;
    const existing = this.hits.get(key);
    if (!existing) {
      return { remaining: this.maxRequests, limit: this.maxRequests, resetAtMs: null };
    }
    const recent = existing.filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      return { remaining: this.maxRequests, limit: this.maxRequests, resetAtMs: null };
    }
    const oldest = recent[0] ?? nowMs;
    return {
      remaining: Math.max(0, this.maxRequests - recent.length),
      limit: this.maxRequests,
      resetAtMs: oldest + this.windowMs,
    };
  }

  check(key: string, nowMs = Date.now()): RateLimitDecision {
    const cutoff = nowMs - this.windowMs;
    const existing = this.hits.get(key);

    if (existing) {
      const recent = existing.filter((ts) => ts > cutoff);
      if (recent.length >= this.maxRequests) {
        const oldest = recent[0] ?? nowMs;
        const resetAtMs = oldest + this.windowMs;
        const retryAfterSeconds = Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000));
        this.hits.set(key, recent);
        return {
          allowed: false,
          saturated: false,
          limit: this.maxRequests,
          remaining: 0,
          resetAtMs,
          retryAfterSeconds,
        };
      }
      recent.push(nowMs);
      this.hits.set(key, recent);
      const oldest = recent[0] ?? nowMs;
      return {
        allowed: true,
        saturated: false,
        limit: this.maxRequests,
        remaining: Math.max(0, this.maxRequests - recent.length),
        resetAtMs: oldest + this.windowMs,
        retryAfterSeconds: 0,
      };
    }

    // New key: reclaim ONLY expired entries. Never evict active counters (prevents quota resets).
    if (this.hits.size >= this.maxKeys) {
      this.reclaimStaleEntries(cutoff);
    }

    if (this.hits.size >= this.maxKeys) {
      const earliestResetAtMs = this.findEarliestResetMs(nowMs);
      const retryAfterSeconds = Math.max(1, Math.ceil((earliestResetAtMs - nowMs) / 1000));
      return {
        allowed: false,
        saturated: true,
        limit: this.maxRequests,
        remaining: 0,
        resetAtMs: earliestResetAtMs,
        retryAfterSeconds,
      };
    }

    this.hits.set(key, [nowMs]);
    return {
      allowed: true,
      saturated: false,
      limit: this.maxRequests,
      remaining: Math.max(0, this.maxRequests - 1),
      resetAtMs: nowMs + this.windowMs,
      retryAfterSeconds: 0,
    };
  }

  /** Undo exactly one reservation, including when multiple hits share a millisecond. */
  release(key: string, hit: number) {
    const hits = this.hits.get(key);
    if (!hits) return;
    const index = hits.indexOf(hit);
    if (index >= 0) hits.splice(index, 1);
    if (!hits.length) this.hits.delete(key);
  }

  private reclaimStaleEntries(cutoff: number): void {
    for (const [k, timestamps] of this.hits) {
      const recent = timestamps.filter((ts) => ts > cutoff);
      if (recent.length === 0) {
        this.hits.delete(k);
      } else if (recent.length !== timestamps.length) {
        this.hits.set(k, recent);
      }
    }
  }

  private findEarliestResetMs(nowMs: number): number {
    let earliest = nowMs + this.windowMs;
    for (const timestamps of this.hits.values()) {
      const oldest = timestamps[0];
      if (oldest !== undefined) {
        const candidate = oldest + this.windowMs;
        if (candidate < earliest) earliest = candidate;
      }
    }
    return earliest;
  }
}

export function buildRateLimitHeaders(decision: RateLimitDecision): Record<string, string> {
  const headers: Record<string, string> = {
    "X-RateLimit-Limit": String(decision.limit),
    "X-RateLimit-Remaining": String(decision.remaining),
    "X-RateLimit-Reset": String(Math.ceil(decision.resetAtMs / 1000)),
  };
  if (!decision.allowed) {
    headers["Retry-After"] = String(decision.retryAfterSeconds);
  }
  return headers;
}

export type WriteRateLimitBucket =
  | "project-create"
  | "project-edit"
  | "project-star"
  | "project-featured"
  | "image-upload"
  | "project-vote"
  | "project-comment"
  | "project-claim"
  | "project-alternative"
  | "solution-submit"
  | "solution-revise"
  | "solution-evaluate"
  | "solution-comment"
  | "invite-claim"
  | "invite-create"
  | "invite-revoke"
  | "pledge-create"
  | "pledge-transition"
  | "abuse-report"
  | "moderation-action"
  | "account-preferences"
  | "saved-filter"
  | "billing-checkout"
  | "billing-portal"
  | "device-start"
  | "device-address"
  | "device-check"
  | "device-confirm"
  | "email-register"
  | "email-login"
  | "email-forgot-password"
  | "email-reset-password"
  | "ai-spec-assist"
  | "ai-pixel-art"
  | "ai-spec-monthly"
  | "ai-pixel-art-monthly"
  | "ai-spec-daily"
  | "ai-art-daily"
  | "ai-discovery"
  | "ai-discovery-daily"
  | "ai-discovery-monthly";

export const ABUSE_REPORT_REASONS = [
  "SPAM",
  "MALICIOUS_LINK",
  "ILLEGAL_OR_HARMFUL",
  "CREDENTIALS_OR_PII_EXPOSURE",
  "HARASSMENT",
  "COPYRIGHT_OR_IMPERSONATION",
] as const;

export type AbuseReportReason = (typeof ABUSE_REPORT_REASONS)[number];

export interface AbuseReportInput {
  targetType: "PROJECT" | "SOLUTION" | "COMMENT" | "IMAGE" | "PLEDGE";
  targetId: string;
  reason: AbuseReportReason;
  details: string;
}

export function validateAbuseReportInput(
  raw: unknown,
): { ok: true; data: AbuseReportInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Abuse report payload must be a JSON object." };
  }
  const input = raw as Record<string, unknown>;
  const targetType = input.targetType;
  if (targetType !== "PROJECT" && targetType !== "SOLUTION" && targetType !== "COMMENT" && targetType !== "IMAGE" && targetType !== "PLEDGE") {
    return { ok: false, error: "Invalid report targetType." };
  }
  const targetId = typeof input.targetId === "string" ? input.targetId.trim() : "";
  if (targetId.length < 2 || targetId.length > 160 || targetId.includes("\0")) {
    return { ok: false, error: "Invalid report targetId." };
  }
  const reason = input.reason as AbuseReportReason;
  if (!ABUSE_REPORT_REASONS.includes(reason)) {
    return { ok: false, error: "Invalid abuse report reason." };
  }
  const details = typeof input.details === "string" ? input.details.trim() : "";
  if (details.length < 10 || details.length > 1000 || details.includes("\0")) {
    return { ok: false, error: "Report details must be between 10 and 1000 characters." };
  }
  return { ok: true, data: { targetType, targetId, reason, details } };
}
