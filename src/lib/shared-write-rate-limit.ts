import { createHmac } from "node:crypto";
import type { RateLimitDecision, WriteRateLimitBucket } from "./abuse-controls.ts";

type CounterResult = {
  allowed: boolean;
  saturated: boolean;
  remaining: number;
  reset_at_ms: bigint;
  now_ms: bigint;
};

export async function checkPostgresWriteRateLimit(
  client: { $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T> },
  secret: string | undefined,
  params: {
    bucket: WriteRateLimitBucket;
    userId: string;
    clientIp: string;
    maxRequests: number;
    windowMs: number;
    maxKeys: number;
  },
): Promise<RateLimitDecision> {
  if (!secret) throw new Error("The shared write limiter requires a configured HMAC key.");

  const { bucket, userId, clientIp, maxRequests, windowMs, maxKeys } = params;
  const keyHash = createHmac("sha256", secret)
    .update(JSON.stringify(["reqcore.write-rate-limit.v1", bucket, userId, clientIp]))
    .digest("hex");
  const [result] = await client.$queryRaw<CounterResult[]>`
    SELECT * FROM reqcore_check_write_rate_limit(
      ${bucket}::text, ${keyHash}::text, ${maxRequests}::integer, ${windowMs}::bigint, ${maxKeys}::integer
    )
  `;
  if (!result) throw new Error("The shared write limiter returned no decision.");

  const resetAtMs = Number(result.reset_at_ms);
  const nowMs = Number(result.now_ms);
  return {
    allowed: result.allowed,
    saturated: result.saturated,
    limit: maxRequests,
    remaining: result.remaining,
    resetAtMs,
    retryAfterSeconds: result.allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
  };
}
