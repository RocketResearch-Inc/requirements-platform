import assert from "node:assert/strict";
import test from "node:test";
import { enforceWriteRateLimit } from "../src/lib/write-rate-limit.ts";
import { checkPostgresWriteRateLimit } from "../src/lib/shared-write-rate-limit.ts";

const routeRequest = {
  bucket: "project-create",
  request: new Request("https://example.invalid/api/projects", {
    headers: { "x-forwarded-for": "192.0.2.11, 192.0.2.18" },
  }),
  userId: "synthetic-user",
  trustedProxyMode: "reverse-proxy",
} as const;

test("shared write quotas use the trusted caller identity and return database retry headers", async () => {
  const response = await enforceWriteRateLimit(routeRequest, async (params) => {
    assert.deepEqual(params, {
      bucket: "project-create",
      userId: "synthetic-user",
      clientIp: "192.0.2.18",
      maxRequests: 15,
      windowMs: 600_000,
      maxKeys: 5000,
    });
    return { allowed: false, saturated: false, limit: 15, remaining: 0, resetAtMs: 12_350, retryAfterSeconds: 3 };
  });
  assert.equal(response?.status, 429);
  assert.equal(response?.headers.get("retry-after"), "3");
  assert.equal(response?.headers.get("x-ratelimit-reset"), "13");
  assert.equal(response?.headers.get("x-ratelimit-remaining"), "0");
});

test("an unavailable shared store blocks the write with an uncached generic error", async () => {
  const response = await enforceWriteRateLimit(routeRequest, async () => {
    throw new Error("synthetic internal database message");
  });
  assert.equal(response?.status, 503);
  assert.match(response?.headers.get("cache-control") ?? "", /no-store/);
  assert.equal(response?.headers.get("vary"), "Cookie");
  assert.doesNotMatch(await response?.text() ?? "", /database message/);
});

test("the PostgreSQL adapter only submits a stable keyed digest of the caller", async () => {
  const calls: unknown[][] = [];
  const client = {
    async $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T> {
      assert.match(query.join("?"), /reqcore_check_write_rate_limit/);
      calls.push(values);
      return [{
        allowed: false,
        saturated: true,
        remaining: 0,
        reset_at_ms: 1_002n,
        now_ms: 1n,
      }] as unknown as T;
    },
  };
  const policy = { maxRequests: 15, windowMs: 600_000, maxKeys: 5000 };
  const firstCaller = { ...policy, bucket: "project-create", userId: "synthetic-user", clientIp: "192.0.2.18" } as const;
  const decision = await checkPostgresWriteRateLimit(client, "synthetic-test-key", firstCaller);
  await checkPostgresWriteRateLimit(client, "synthetic-test-key", firstCaller);
  await checkPostgresWriteRateLimit(client, "synthetic-test-key", { ...firstCaller, clientIp: "192.0.2.19" });
  await assert.rejects(checkPostgresWriteRateLimit(client, undefined, firstCaller));

  assert.deepEqual(decision, {
    allowed: false,
    saturated: true,
    limit: 15,
    remaining: 0,
    resetAtMs: 1_002,
    retryAfterSeconds: 2,
  });
  assert.equal(calls.length, 3);
  assert.match(String(calls[0][1]), /^[0-9a-f]{64}$/);
  assert.deepEqual(calls[0], ["project-create", calls[0][1], 15, 600_000, 5000]);
  assert.deepEqual(calls[1], calls[0]);
  assert.notEqual(calls[2][1], calls[0][1]);
  assert.doesNotMatch(JSON.stringify(calls), /synthetic-user|192\.0\.2\./);
});
