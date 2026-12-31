import { createHash, createHmac } from "node:crypto";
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
): Promise<RateLimitDecision & { release?: () => Promise<void> }> {
  if (!secret) throw new Error("The shared write limiter requires a configured HMAC key.");

  const { bucket, userId, clientIp, maxRequests, windowMs, maxKeys } = params;
  const daily = bucket === "ai-spec-daily" || bucket === "ai-art-daily" || bucket === "ai-discovery-daily";
  const keyHash = daily
    ? createHash("sha256").update("deployment.v1:" + bucket).digest("hex")
    : createHmac("sha256", secret)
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
  const refundable = result.allowed && (bucket === "ai-spec-monthly" || bucket === "ai-pixel-art-monthly" || bucket === "ai-discovery-monthly");
  return {
    ...(refundable ? { release: () => releaseMonthlyHit(bucket, keyHash, result.now_ms, windowMs) } : {}),
    allowed: result.allowed,
    saturated: result.saturated,
    limit: maxRequests,
    remaining: result.remaining,
    resetAtMs,
    retryAfterSeconds: result.allowed ? 0 : Math.max(1, Math.ceil((resetAtMs - nowMs) / 1000)),
  };
}

// Reuse the limiter's transaction lock and DB timestamp. Never keep a connection
// or a lock during inference. Concurrent hits at the same time are interchangeable.
async function releaseMonthlyHit(bucket: string, keyHash: string, hit: bigint, windowMs: number) {
  const { db } = await import("./db.ts");
  await db.$transaction(async (tx) => {
    await tx.$executeRaw`SET LOCAL lock_timeout = '2s'`;
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('reqcore.write-rate-limit.v1'), hashtext(${bucket}::text))::text`;
    const where = { bucket_keyHash: { bucket, keyHash } };
    const row = await tx.writeRateLimitCounter.findUniqueOrThrow({ where });
    const hitsMs = row.hitsMs.slice();
    const index = hitsMs.indexOf(hit);
    if (index === -1) throw new Error("AI reservation missing");
    hitsMs.splice(index, 1);
    if (!hitsMs.length) {
      await tx.writeRateLimitCounter.delete({ where });
    } else {
      const expiresAtMs = hitsMs.reduce((a, b) => a > b ? a : b) + BigInt(windowMs);
      await tx.writeRateLimitCounter.update({ where, data: { hitsMs, expiresAtMs } });
    }
  }, { isolationLevel: "ReadCommitted" });
}
