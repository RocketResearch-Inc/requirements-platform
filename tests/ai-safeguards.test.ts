import { it } from "node:test";
import assert from "node:assert/strict";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { loadConfig } from "../src/lib/config.ts";
import { createAiProviderAdapter, normalizeExpandedSpecOutput } from "../src/lib/ai/providers.ts";
import { expandProjectSpecDraft, generateProjectPixelArt } from "../src/lib/ai/service.ts";
import { mergeSuggestion } from "../src/lib/ai/proposal.ts";
import { enforcePerUserMonthlyQuota } from "../src/lib/write-rate-limit.ts";
import { checkPostgresWriteRateLimit } from "../src/lib/shared-write-rate-limit.ts";

const enabled = { NODE_ENV: "production", AI_SPEC_ASSIST_ENABLED: "true", AI_PIXEL_ART_ENABLED: "true",
  AI_SPEC_PROVIDER: "openai", OPENAI_API_KEY: "fixture" };
const user = { id: "local", email: "test@example.invalid", username: "fixture", emailVerified: new Date(),
  role: "USER", accountTier: "PRO", hasActiveOfficialSubscription: false, hasActiveProSubscription: true } as const;
const config = loadConfig({ PLATFORM_MODE: "hosted", IMAGE_UPLOADS_ENABLED: "true" });
const aiConfig = loadAiAssistConfig(enabled);
const spec = { title: "Suggested", description: "Suggested context", deliverable: "Suggested output",
  tags: ["demo"], requirements: [{ title: "Proposed test", priority: "MUST_HAVE" as const }] };

it("never routes a native key to custom gateways, typos or conflicting Azure endpoints", () => {
  for (const overrides of [
    { AI_SPEC_BASE_URL: "https://relay.invalid" }, { AI_SPEC_PROVIDER: "openai-compatible" },
    { AI_SPEC_PROVIDER: "openai-compatible", AI_SPEC_BASE_URL: "https://relay.invalid" },
    { AI_SPEC_PROVIDER: "azure-openai", AZURE_OPENAI_ENDPOINT: "https://right.openai.azure.com",
      AZURE_OPENAI_API_KEY: "fixture", AI_SPEC_BASE_URL: "https://other.openai.azure.com" },
    { AI_SPEC_PROVIDER: "gemini", GOOGLE_API_KEY: "fixture" },
    { AI_SPEC_PROVIDER: "anthropic", AI_API_KEY: "fixture" },
  ]) {
    const c = loadAiAssistConfig({ ...enabled, ...overrides });
    assert.equal(c.specAssistEnabled, false);
    assert.equal(c.specApiKey, null);
  }
  const custom = { ...enabled, AI_SPEC_PROVIDER: "openai-compatible", AI_SPEC_API_KEY: "fixture2" };
  for (const url of ["http://relay.invalid", "https://user@relay.invalid", "https://relay.invalid/?key=value"]) {
    assert.equal(loadAiAssistConfig({ ...custom, AI_SPEC_BASE_URL: url }).specAssistEnabled, false);
  }
  assert.equal(loadAiAssistConfig({ ...custom, AI_SPEC_BASE_URL: "https://relay.invalid/v1" }).specApiKey, "fixture2");
  assert.equal(loadAiAssistConfig({ ...enabled, AI_IMAGE_PROVIDER: "gemenii" }).pixelArtEnabled, false);
  assert.equal(loadAiAssistConfig({ ...enabled, AI_SPEC_DAILY_ATTEMPTS: "31oops" }).specAssistEnabled, false);
  assert.equal(loadAiAssistConfig({ ...enabled, AI_ART_DAILY_ATTEMPTS: "0" }).pixelArtEnabled, false);
  assert.equal(loadAiAssistConfig({ AI_SPEC_PROVIDER: "mock", AI_PIXEL_ART_ENABLED: "true" }).imageProvider, "mock");
});

it("limits provider output, rejects malformed image encodings and refuses redirects", async () => {
  let observed = false;
  const adapter = createAiProviderAdapter(async (_url, init) => {
    assert.equal(init?.redirect, "error");
    assert.equal(init?.cache, "no-store");
    assert.equal(JSON.parse(String(init?.body)).max_tokens, 1800);
    observed = true;
    return new Response(" ".repeat(131073) + JSON.stringify({ choices: [{ message: { content: JSON.stringify(spec) } }] }));
  });
  await assert.rejects(adapter.expandSpec({ prompt: "Test idea" }, aiConfig), /Invalid AI response/);
  assert.ok(observed);
  for (const value of [{ length: 10 }, [12], "not base64!"]) {
    const fake = createAiProviderAdapter(async () => Response.json({ data: [{ b64_json: value }] }));
    await assert.rejects(fake.generatePixelArt({ title: "Demo", description: "Example" },
      loadAiAssistConfig({ ...enabled, AI_IMAGE_PROVIDER: "openai" })), /Invalid image encoding/);
  }
});

it("keeps authored content and exact details, removes duplicate suggestions and respects 50 items", () => {
  const requirements = Array.from({length: 49}, (_, i) => ({ title: "Item   " + i, priority: "NICE_TO_HAVE" as const, details: "Human notes" }));
  const current = { title: "Human title", description: "", deliverable: "Human output", tagsText: "dev, ai", requirements };
  const result = mergeSuggestion(current, { ...spec, requirements: [
    { title: "ITEM  42", priority: "MUST_HAVE" }, ...spec.requirements, { title: "Over capacity", priority: "MUST_HAVE" }] });
  assert.deepEqual(result, { ...current, description: spec.description, requirements: [...requirements, ...spec.requirements] });
  assert.equal(requirements.length, 49);
  assert.throws(() => normalizeExpandedSpecOutput({ ...spec, requirements: [{ title: "abc", priority: "UNKNOWN" }] }, { prompt: "" }));
  assert.throws(() => normalizeExpandedSpecOutput({ ...spec, requirements: [{ title: "Item 42", priority: "NICE_TO_HAVE" }] },
    { prompt: "", currentRequirements: requirements, currentTags: ["ai"], currentTitle: "Title", currentDescription: "Text", currentDeliverable: "Existing" }));
});

it("blocks absent, malformed and private visibility or oversized drafts before quota or inference", async () => {
  let charges = 0;
  const consumeQuota = async (): Promise<never> => { charges++; throw new Error("Unexpected quota charge"); };
  for (const visibility of [undefined, "private", "PRIVATE", 1]) {
    for (const generate of [expandProjectSpecDraft, generateProjectPixelArt]) {
      const result = await generate({ config, user, aiConfig, consumeQuota, rawBody: { title: "Draft", visibility } });
      assert.equal(result.statusCode, visibility === "PRIVATE" ? 403 : 400);
    }
  }
  for (const input of [{ prompt:"a".repeat(2501) }, { deliverable:"b".repeat(401) }, { tags:["c".repeat(33)] },
    { requirements:[{title:"d".repeat(301),priority:"MUST_HAVE"}] }]) {
    assert.equal((await expandProjectSpecDraft({ config, user, aiConfig, consumeQuota,
      rawBody:{ title:"Draft", visibility:"PUBLIC", ...input } })).statusCode, 400);
  }
  assert.equal(charges, 0);
});

it("refunds failed inference once, keeps deployment attempts, and returns a closed failure on storage errors", async () => {
  const nowMs = 1800000000000;
  const reserve = (id: string, time = nowMs) => enforcePerUserMonthlyQuota({
    bucket: "ai-spec-monthly", userId: id, maxRequests: 1, dailyAttempts: 2,
    featureLabel: "test", nowMs: time }, async () => null);
  const first = await reserve("a");
  assert.ok(first.ok);
  const adapter = createAiProviderAdapter(async () => Response.json({ error: "private failure" }, {status: 500}));
  const params = { user, aiConfig, config, rawBody: { title: "Example", visibility: "PUBLIC" }, adapter };
  const quota = {remaining: 0, limit: 1, windowDays: 30};
  const failed = await expandProjectSpecDraft({ ...params, consumeQuota: async () => ({ok:true, quota, release:first.release}) });
  assert.equal(failed.statusCode, 502);
  assert.ok(!JSON.stringify(failed).includes("private failure"));
  assert.ok((await reserve("a")).ok);
  await first.release();
  assert.equal((await reserve("a")).ok, false);
  const blocked = await reserve("b");
  assert.ok(!blocked.ok);
  assert.equal(blocked.response.status, 429);
  assert.ok((await reserve("b", nowMs + 86400001)).ok);
  const failedRefund = await expandProjectSpecDraft({ ...params, consumeQuota: async () => ({ ok:true, quota,
    release: async () => { throw new Error("offline"); } }) });
  assert.equal(failedRefund.statusCode, 503);
});

it("rotation keeps deployment counters stable and account identifiers keyed", async () => {
  const keys: unknown[] = [];
  const db = { async $queryRaw<T>(_q: TemplateStringsArray, ...args: unknown[]) {
    keys.push(args[1]);
    return [{ allowed:false, saturated:false, remaining:0, reset_at_ms:100n, now_ms:1n }] as T;
  }};
  for (const bucket of ["ai-spec-daily","ai-spec-monthly"] as const) {
    for (const secret of ["one", "two"]) await checkPostgresWriteRateLimit(db, secret,
      { bucket, userId:"id", clientIp:"all", maxRequests:1, windowMs:1000, maxKeys:1 });
  }
  assert.equal(keys[0], keys[1]);
  assert.notEqual(keys[2], keys[3]);
});

import { canAccessAiPilot } from "../src/lib/ai/pilot.ts";
import { readFileSync } from "node:fs";

it("restricts both APIs and all composer surfaces to one verified active Pro under the hosted pilot", () => {
  const hosted = { PLATFORM_MODE:"hosted", RENDER:"true" };
  const pilot = { ...hosted, AI_PILOT_EMAIL: user.email.toUpperCase() };
  assert.ok(canAccessAiPilot(user, pilot));
  assert.ok(canAccessAiPilot(null, {}));
  assert.equal(canAccessAiPilot(user, hosted), false);
  for (const v of ["", " ", "*", user.email + ",other@example.invalid", "unrelated@example.invalid"]) {
    assert.equal(canAccessAiPilot(user, {AI_PILOT_EMAIL:v}), false);
  }
  for (const other of [null, { ...user, emailVerified:null }, { ...user, accountTier:"FREE" as const },
    { ...user, hasActiveProSubscription:false }, { ...user,email:"other@example.invalid",role:"ADMIN" as const }]) {
    assert.equal(canAccessAiPilot(other, pilot), false);
  }
  const cfg = loadAiAssistConfig({ ...pilot, ...enabled, AI_ALLOW_PRIVATE_PROJECTS:"true",AI_REQUIRE_PRO:"false" });
  assert.ok(cfg.requirePro && !cfg.allowPrivateProjects);
  assert.ok(!JSON.stringify(loadConfig(pilot)).includes(user.email.toUpperCase()));
  for (const path of ["expand-spec","pixel-art"]) {
    const route = readFileSync(new URL("../src/app/api/ai/"+path+"/route.ts",import.meta.url),"utf8");
    assert.match(route,/if \(!canAccessAiPilot\(user\)\)/);
    assert.ok(route.indexOf("!canAccessAiPilot(user)") < route.indexOf("await enforceWriteRateLimit"));
  }
  for (const page of ["account/page","projects/new/page","layout"]) {
    assert.match(readFileSync(new URL("../src/app/"+page+".tsx",import.meta.url),"utf8"),/canAccessAiPilot\(user\)/);
  }
});

it("uses the Gemini text endpoint for both opt-ins, with no paid image call or internal thoughts", async () => {
  const cfg = loadAiAssistConfig({ ...enabled, AI_SPEC_PROVIDER:"gemini", AI_SPEC_API_KEY:"fixture",
    AI_IMAGE_PROVIDER:"pixel-grid",AI_PILOT_EMAIL:user.email });
  const calls: string[] = [];
  const adapter = createAiProviderAdapter(async (url,init) => {
    calls.push(String(url));
    assert.equal(String(url),"https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent");
    const body=JSON.parse(String(init?.body));
    assert.deepEqual(body.generationConfig,{ maxOutputTokens:1800,responseMimeType:"application/json" });
    const grid = { palette: { ".":"#234567", a:"#abcdef" }, rows:Array(16).fill("..aa............"), altText:"Demo grid image" };
    return Response.json({ candidates:[{content:{parts:[{thought:true,text:"untrusted thought"},{text:JSON.stringify(calls.length===1?spec:grid)}]}}] });
  });
  assert.equal((await adapter.expandSpec({prompt:"Test draft"},cfg)).title,spec.title);
  assert.equal((await adapter.generatePixelArt({title:"Test",description:"Test draft"},cfg)).mimeType,"image/png");
  assert.equal(calls.length,2);
});
