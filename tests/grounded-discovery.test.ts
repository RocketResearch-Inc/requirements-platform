import { test } from "node:test";
import assert from "node:assert/strict";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { loadAiDiscoveryConfig } from "../src/lib/ai/discovery-config.ts";
import { createDiscoveryProviderAdapter } from "../src/lib/ai/discovery-providers.ts";
import { discoverExternalAlternativeSolutions } from "../src/lib/ai/discovery-service.ts";
import { loadConfig } from "../src/lib/config.ts";
import { mergeResearchCandidates, remapAssessments, sanitizeExternalHttpsUrl } from "../src/lib/existing-solutions.ts";
import { checkPostgresWriteRateLimit } from "../src/lib/shared-write-rate-limit.ts";
import { enforcePerUserMonthlyQuota } from "../src/lib/write-rate-limit.ts";

test("production discovery reservations are refundable and the daily cap survives secret rotation", async () => {
  const hits: unknown[][] = [];
  const db = { async $queryRaw<T>(_sql: TemplateStringsArray, ...args: unknown[]) {
    hits.push(args);
    return [{ allowed: true, saturated: false, remaining: 2, reset_at_ms: 20000n, now_ms: 100n }] as T;
  } };
  for (const secret of ["first", "second"]) {
    const result = await enforcePerUserMonthlyQuota({
      bucket: "ai-discovery-monthly", userId: "synthetic", maxRequests: 8, dailyAttempts: 12, featureLabel: "Search",
    }, params => checkPostgresWriteRateLimit(db, secret, params));
    assert.ok(result.ok);
    assert.equal(typeof result.release, "function");
  }
  assert.deepEqual(hits.map(h => h[0]), ["ai-discovery-monthly", "ai-discovery-daily", "ai-discovery-monthly", "ai-discovery-daily"]);
  assert.notEqual(hits[0][1], hits[2][1]);
  assert.equal(hits[1][1], hits[3][1]);
});

test("discovery rejects ambiguous visibility and refunds an ungrounded answer", async () => {
  const env = { AI_DISCOVERY_ENABLED: "true", GEMINI_API_KEY: "fixture", AI_ALLOW_PRIVATE_PROJECTS: "true",
    AI_DISCOVERY_ALLOW_PRIVATE_PROJECTS: "true", AI_DISCOVERY_PROVIDER: "gemini-grounding" };
  const discoveryConfig = loadAiDiscoveryConfig(env);
  assert.equal(discoveryConfig.allowPrivateProjects, false);
  assert.equal(loadAiDiscoveryConfig({ ...env, GEMINI_API_KEY: "" }).enabled, false);
  assert.equal(loadAiDiscoveryConfig({ ...env, ALLOW_READ_ONLY_PREVIEW: "true" }).enabled, false);
  let refunds = 0, calls = 0;
  for (const visibility of [undefined, "invalid", "PRIVATE", "PUBLIC"]) {
    const outcome = await discoverExternalAlternativeSolutions({
      config: loadConfig({ PLATFORM_MODE: "hosted", APP_URL: "https://example.org" }),
      aiConfig: loadAiAssistConfig(env), discoveryConfig,
      user: { id: "pro", email: "test@example.org", emailVerified: new Date(), role: "USER",
        accountTier: "PRO", hasActiveProSubscription: true, hasActiveOfficialSubscription: false },
      rawBody: { title: "Drawing app", visibility, requirements: [{ title: "Offline support" }] },
      adapter: createDiscoveryProviderAdapter(async () => {
        calls++;
        return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "AI guess" }] } }] });
      }),
      consumeQuota: async () => ({ ok: true, release: async () => { refunds++; },
        quota: { remaining: 7, limit: 8, windowDays: 30 } }),
    });
    assert.equal(outcome.statusCode, visibility === "PUBLIC" ? 502 : visibility === "PRIVATE" ? 403 : 400);
  }
  assert.equal(calls, 1);
  assert.equal(refunds, 1);
});

test("evidence follows the same criterion only, across moves, deletions and replacements", () => {
  const before = ["Offline", "Import"].map(title => ({ title, priority: "MUST_HAVE" as const }));
  const cells = [{ requirementKey: "REQ-1", status: "MET" as const, source: "DOCUMENTED" as const,
    evidence: "works", sourceUrl: null, uncertainty: null }];
  assert.equal(remapAssessments(cells, before, before.slice().reverse())[0].requirementKey, "REQ-2");
  assert.deepEqual(remapAssessments(cells, before, before.slice(1)), []);
  assert.deepEqual(remapAssessments(cells, before, [{ ...before[0], details: "New condition" }]), []);
  assert.deepEqual(remapAssessments(cells, before, [before[0], before[0]]), []);
  assert.equal(sanitizeExternalHttpsUrl("http://example.org"), null);
});

test("repeat research fills an existing tool without overwriting human evidence", () => {
  const cell = { requirementKey: "REQ-1", status: "MET" as const, source: "REQUESTER_CONFIRMED" as const,
    evidence: "verified", sourceUrl: null, uncertainty: null };
  const tool = { id: "old", name: "Tool", kind: "EXISTING_PRODUCT" as const, summary: null,
    url: null, pricing: null, assessments: [cell] };
  const claim = { ...cell, status: "PARTIAL" as const, source: "DOCUMENTED" as const };
  const merged = mergeResearchCandidates([tool], [{ ...tool, id: "new", name: "tool",
    assessments: [claim, { ...claim, requirementKey: "REQ-2" }] }]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, "old");
  assert.deepEqual(merged[0].assessments, [cell, { ...claim, requirementKey: "REQ-2" }]);
});
