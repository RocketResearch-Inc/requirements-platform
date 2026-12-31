import { createHash, createHmac } from "node:crypto";
import type { RateLimitDecision, WriteRateLimitBucket } from "./abuse-controls.ts";

type CounterResult = {
  allowed: boolean;
  saturated: boolean;
  remaining: number;
  reset_at_ms: bigint;
  now_ms: bigint;
};

function computeRateLimitKeyHash(
  bucket: WriteRateLimitBucket,
  userId: string,
  clientIp: string,
  secret: string,
): string {
  const daily = bucket === "ai-spec-daily" || bucket === "ai-art-daily" || bucket === "ai-discovery-daily";
  return daily
    ? createHash("sha256").update("deployment.v1:" + bucket).digest("hex")
    : createHmac("sha256", secret)
        .update(JSON.stringify(["reqcore.write-rate-limit.v1", bucket, userId, clientIp]))
        .digest("hex");
}

/**
 * Read-only balance inspection against the shared Postgres rate-limit table.
 * Consumes zero credits and takes no locks.
 */
export async function peekPostgresWriteRateLimit(
  client: {
    writeRateLimitCounter?: {
      findUnique(args: {
        where: { bucket_keyHash: { bucket: string; keyHash: string } };
        select: { hitsMs: true };
      }): Promise<{ hitsMs: bigint[] } | null>;
    };
  },
  secret: string | undefined,
  params: {
    bucket: WriteRateLimitBucket;
    userId: string;
    clientIp: string;
    maxRequests: number;
    windowMs: number;
    nowMs?: number;
  },
): Promise<{ remaining: number; limit: number; resetAtMs: number | null }> {
  if (!secret || !client.writeRateLimitCounter) {
    throw new Error("The shared write limiter requires a configured store and HMAC key.");
  }
  const keyHash = computeRateLimitKeyHash(params.bucket, params.userId, params.clientIp, secret);
  const row = await client.writeRateLimitCounter.findUnique({
    where: { bucket_keyHash: { bucket: params.bucket, keyHash } },
    select: { hitsMs: true },
  });
  const nowMs = params.nowMs ?? Date.now();
  const cutoff = BigInt(nowMs - params.windowMs);
  const active = (row?.hitsMs ?? []).filter((h) => h > cutoff).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (active.length === 0) {
    return { remaining: params.maxRequests, limit: params.maxRequests, resetAtMs: null };
  }
  return {
    remaining: Math.max(0, params.maxRequests - active.length),
    limit: params.maxRequests,
    resetAtMs: Number(active[0]) + params.windowMs,
  };
}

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
  const keyHash = computeRateLimitKeyHash(bucket, userId, clientIp, secret);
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
