import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getPublicAiAssistCapabilities, loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { buildMockPixelArtGrid, encodePixelArtPng, validatePixelArtGridSpec } from "../src/lib/ai/pixel-art-png.ts";
import { mergeSuggestion } from "../src/lib/ai/proposal.ts";
import {
  createAiProviderAdapter,
  extractJsonObjectFromText,
  normalizeExpandedSpecOutput,
} from "../src/lib/ai/providers.ts";
import { expandProjectSpecDraft, generateProjectPixelArt } from "../src/lib/ai/service.ts";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import { detectAllowedImageFormat, MAX_PROJECT_IMAGE_BYTES } from "../src/lib/image-storage.ts";
import { isSafeAvatarPngDataUrl, isValidAvatarImage } from "../src/lib/profile-service.ts";
import { validateCreateProjectInput } from "../src/lib/validation.ts";
import { enforcePerUserMonthlyQuota } from "../src/lib/write-rate-limit.ts";

const FREE_USER: EntitlementUser = {
  id: "user_ai_free",
  email: "builder@example.com",
  emailVerified: new Date("2026-12-01T00:00:00Z"),
  username: "builder",
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: false,
};

const PRO_USER: EntitlementUser = {
  ...FREE_USER,
  id: "user_ai_pro",
  email: "pro@example.com",
  username: "probuilder",
  accountTier: "PRO",
  hasActiveProSubscription: true,
};

describe("Provider-agnostic opt-in AI spec expansion and 8-bit pixel art", () => {
  it("defaults completely OFF and enforces production safety and provider credential rules", () => {
    const defaultAi = loadAiAssistConfig({});
    assert.equal(defaultAi.specAssistEnabled, false);
    assert.equal(defaultAi.pixelArtEnabled, false);
    assert.equal(defaultAi.allowPrivateProjects, false);
    assert.equal(defaultAi.requirePro, true);
    assert.equal(defaultAi.specMonthlyLimit, 12);
    assert.equal(defaultAi.pixelArtMonthlyLimit, 2);

    // Monthly quotas clamp safely inside the Postgres 1..60 counter bound
    const clampedAi = loadAiAssistConfig({
      AI_SPEC_MONTHLY_LIMIT: "999",
      AI_PIXEL_ART_MONTHLY_LIMIT: "0",
      AI_REQUIRE_PRO: "false",
    });
    assert.equal(clampedAi.specMonthlyLimit, 60);
    assert.equal(clampedAi.pixelArtMonthlyLimit, 1);
    assert.equal(clampedAi.requirePro, false);

    const defaultPlatform = loadConfig({ PLATFORM_MODE: "hosted" });
    assert.equal(defaultPlatform.aiSpecAssistEnabled, false);
    assert.equal(defaultPlatform.aiPixelArtEnabled, false);
    assert.equal(defaultPlatform.aiAllowPrivateProjects, false);

    // Mock provider allowed in dev/test, blocked in production
    const devMock = loadAiAssistConfig({
      NODE_ENV: "development",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "mock",
      AI_IMAGE_PROVIDER: "mock",
    });
    assert.equal(devMock.specAssistEnabled, true);
    assert.equal(devMock.pixelArtEnabled, true);

    const prodMock = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "mock",
      AI_IMAGE_PROVIDER: "mock",
    });
    assert.equal(prodMock.specAssistEnabled, false);
    assert.equal(prodMock.pixelArtEnabled, false);

    // Non-HTTPS Azure endpoint rejected in production; HTTPS accepted
    const prodHttpAzure = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_SPEC_PROVIDER: "azure-openai",
      AZURE_OPENAI_ENDPOINT: "http://insecure.openai.azure.com",
      AZURE_OPENAI_API_KEY: "test-key",
    });
    assert.equal(prodHttpAzure.specAssistEnabled, false);

    const prodHttpsAzure = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "azure-openai",
      AZURE_OPENAI_ENDPOINT: "https://rocket.openai.azure.com",
      AZURE_OPENAI_API_KEY: "test-key",
    });
    assert.equal(prodHttpsAzure.specAssistEnabled, true);
    assert.equal(prodHttpsAzure.pixelArtEnabled, true);
    assert.equal(prodHttpsAzure.imageProvider, "pixel-grid");

    // Anthropic text credits automatically unlock pixel-grid 8-bit art when opted in
    const anthropicWithGrid = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "sk-ant-test",
    });
    assert.equal(anthropicWithGrid.specAssistEnabled, true);
    assert.equal(anthropicWithGrid.pixelArtEnabled, true);
    assert.equal(anthropicWithGrid.imageProvider, "pixel-grid");

    // Read-only preview forces all AI flags OFF
    const previewCfg = loadAiAssistConfig(
      {
        AI_SPEC_ASSIST_ENABLED: "true",
        AI_PIXEL_ART_ENABLED: "true",
        AI_ALLOW_PRIVATE_PROJECTS: "true",
        AI_SPEC_PROVIDER: "gemini",
        GEMINI_API_KEY: "gem-key",
      },
      { allowReadOnlyPreview: true },
    );
    assert.equal(previewCfg.specAssistEnabled, false);
    assert.equal(previewCfg.pixelArtEnabled, false);
    assert.equal(previewCfg.allowPrivateProjects, false);

    // Public capability object only exposes safe booleans and quota numbers
    const pub = getPublicAiAssistCapabilities(anthropicWithGrid);
    assert.deepEqual(Object.keys(pub).sort(), [
      "allowPrivateProjects",
      "pixelArtEnabled",
      "pixelArtMonthlyLimit",
      "requirePro",
      "specAssistEnabled",
      "specMonthlyLimit",
    ]);
  });

  it("encodes crisp valid 8-bit PNG images that pass magic-byte format detection", () => {
    const grid = buildMockPixelArtGrid("CLI diff monitor for AI coding agents");
    const pngBytes = encodePixelArtPng(grid, { targetSize: 384 });
    assert.ok(pngBytes.length > 100 && pngBytes.length < MAX_PROJECT_IMAGE_BYTES);
    const detected = detectAllowedImageFormat(pngBytes);
    assert.deepEqual(detected, { mimeType: "image/png", ext: "png" });

    // Strict validation rejects malformed palette, unknown grid chars, and blank grids
    assert.equal(validatePixelArtGridSpec({ palette: { ".": "not-a-hex" }, rows: Array(16).fill(".".repeat(16)) }).ok, false);
    assert.equal(
      validatePixelArtGridSpec({
        palette: { ".": "#0f172a", "a": "#38bdf8" },
        rows: Array.from({ length: 16 }, () => "..aa?a.........."),
        altText: "Malformed unknown key",
      }).ok,
      false,
    );
    const valid = validatePixelArtGridSpec({
      palette: { ".": "#0f172a", "a": "#38bdf8" },
      rows: Array.from({ length: 16 }, () => "..aaaa.........."),
      altText: "8-bit cyan terminal emblem",
    });
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.equal(valid.spec.rows[0], "..aaaa..........");
      assert.equal(valid.spec.altText, "8-bit cyan terminal emblem");
    }
  });

  it("supports OpenAI, Azure OpenAI, Gemini, Anthropic, and pixel-grid provider HTTP adapters", async () => {
    const calls: Array<{ url: string; headers: Record<string, string>; body: Record<string, unknown> }> = [];
    const sampleSpecJson = JSON.stringify({
      title: "Offline Markdown Sync CLI",
      description: "## Overview\nSync local notes cleanly with dry-run previews.",
      deliverable: "Cross-platform CLI binary + test suite",
      tags: ["CLI", "Markdown_Sync", "dev tools"],
      requirements: [
        { title: "Support deterministic two-way markdown sync", priority: "MUST_HAVE" },
        { title: "Provide a --dry-run preview diff before writing files", priority: "MUST_HAVE" },
        { title: "Optional interactive conflict resolver", priority: "NICE_TO_HAVE" },
      ],
    });
    const samplePixelGridJson = JSON.stringify({
      palette: { ".": "#0b1120", "a": "#38bdf8", "b": "#34d399" },
      rows: Array.from({ length: 16 }, (_, y) =>
        y === 0 || y === 15 ? "................" : "..aaaaaaaaaaaa..",
      ),
      altText: "8-bit retro cyan and emerald monitor icon",
    });

    const samplePngBytes = encodePixelArtPng(buildMockPixelArtGrid("test"), { targetSize: 128 });
    const samplePngB64 = Buffer.from(samplePngBytes).toString("base64");

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, headers, body });

      if (url.includes("/chat/completions")) {
        const isPixel = JSON.stringify(body).includes("32x32 pixel-art");
        return new Response(
          JSON.stringify({ choices: [{ message: { content: isPixel ? samplePixelGridJson : sampleSpecJson } }] }),
          { status: 200 },
        );
      }
      if (url.includes(":generateContent")) {
        if ((body.generationConfig as { responseModalities?: string[] } | undefined)?.responseModalities?.includes("IMAGE")) {
          return new Response(
            JSON.stringify({
              candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: samplePngB64 } }] } }],
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: `\`\`\`json\n${sampleSpecJson}\n\`\`\`` }] } }] }),
          { status: 200 },
        );
      }
      if (url.includes("/messages")) {
        return new Response(
          JSON.stringify({ content: [{ type: "text", text: sampleSpecJson }] }),
          { status: 200 },
        );
      }
      if (url.includes("/images/generations")) {
        return new Response(JSON.stringify({ data: [{ b64_json: samplePngB64 }] }), { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    };

    const adapter = createAiProviderAdapter(fakeFetch);

    // 1. Gemini spec expansion + Gemini native image generation
    const geminiCfg = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "gemini",
      AI_IMAGE_PROVIDER: "gemini",
      GEMINI_API_KEY: "gem-secret",
    });
    const gemSpec = await adapter.expandSpec({ prompt: "- sync markdown\n- dry-run mode" }, geminiCfg);
    assert.equal(gemSpec.title, "Offline Markdown Sync CLI");
    assert.equal(validateCreateProjectInput({ ...gemSpec, visibility: "PUBLIC", bountyAmountCents: 0 }).ok, true);
    const gemImg = await adapter.generatePixelArt({ title: gemSpec.title, description: gemSpec.description }, geminiCfg);
    assert.equal(gemImg.mimeType, "image/png");

    // 2. Azure OpenAI spec expansion + pixel-grid PNG generation
    const azureCfg = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "azure-openai",
      AI_SPEC_MODEL: "my-gpt41-mini",
      AZURE_OPENAI_ENDPOINT: "https://rocket.openai.azure.com",
      AZURE_OPENAI_API_KEY: "az-secret",
    });
    const azSpec = await adapter.expandSpec({ prompt: "sync markdown notes" }, azureCfg);
    assert.equal(azSpec.requirements.length, 3);
    const azGridImg = await adapter.generatePixelArt({ title: azSpec.title, description: azSpec.description }, azureCfg);
    assert.equal(azGridImg.mimeType, "image/png");
    assert.equal(azGridImg.altText, "8-bit retro cyan and emerald monitor icon");

    // 3. Anthropic Claude spec expansion
    const anthropicCfg = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_SPEC_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "ant-secret",
    });
    const antSpec = await adapter.expandSpec({ prompt: "sync markdown notes" }, anthropicCfg);
    assert.equal(antSpec.title, "Offline Markdown Sync CLI");

    // 4. OpenAI native image generation
    const openaiImgCfg = loadAiAssistConfig({
      NODE_ENV: "production",
      AI_PIXEL_ART_ENABLED: "true",
      AI_IMAGE_PROVIDER: "openai",
      OPENAI_API_KEY: "oai-secret",
    });
    const oaiImg = await adapter.generatePixelArt({ title: "CLI Tool", description: "Syncs notes" }, openaiImgCfg);
    assert.equal(oaiImg.mimeType, "image/png");

    assert.ok(calls.some((c) => c.url.includes("generativelanguage.googleapis.com") && c.headers["x-goog-api-key"] === "gem-secret"));
    assert.ok(calls.some((c) => c.url.includes("rocket.openai.azure.com/openai/deployments/my-gpt41-mini/chat/completions") && c.headers["api-key"] === "az-secret"));
    assert.ok(calls.some((c) => c.url.includes("api.anthropic.com/v1/messages") && c.headers["x-api-key"] === "ant-secret"));
    assert.ok(calls.some((c) => c.url.includes("api.openai.com/v1/images/generations") && c.headers.Authorization === "Bearer oai-secret"));
  });

  it("enforces authentication, Pro gating, opt-in feature gates, monthly quotas, and private-project guardrails", async () => {
    const platformCfg = loadConfig({ PLATFORM_MODE: "hosted", IMAGE_UPLOADS_ENABLED: "true" });
    const mockAiCfg = loadAiAssistConfig({
      NODE_ENV: "development",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_PIXEL_ART_ENABLED: "true",
      AI_SPEC_PROVIDER: "mock",
      AI_IMAGE_PROVIDER: "mock",
    });
    assert.equal(mockAiCfg.requirePro, true);

    // Unauthenticated -> 401
    const unauthSpec = await expandProjectSpecDraft({
      user: null,
      rawBody: { prompt: "- build a fast diff tool" },
      config: platformCfg,
      aiConfig: mockAiCfg,
    });
    assert.equal(unauthSpec.ok, false);
    if (!unauthSpec.ok) assert.equal(unauthSpec.statusCode, 401);

    // Disabled -> 503
    const disabledSpec = await expandProjectSpecDraft({
      user: PRO_USER,
      rawBody: { prompt: "- build a fast diff tool" },
      config: platformCfg,
      aiConfig: loadAiAssistConfig({}),
    });
    assert.equal(disabledSpec.ok, false);
    if (!disabledSpec.ok) assert.equal(disabledSpec.statusCode, 503);

    // Free account blocked by default AI_REQUIRE_PRO=true -> 403 + upgradeRequired, without consuming quota
    let quotaCalls = 0;
    const freeBlockedSpec = await expandProjectSpecDraft({
      user: FREE_USER,
      rawBody: { prompt: "- build a fast diff tool", visibility: "PUBLIC" },
      config: platformCfg,
      aiConfig: mockAiCfg,
      consumeQuota: async () => {
        quotaCalls += 1;
        return { ok: true, quota: { remaining: 11, limit: 12, windowDays: 30 } };
      },
    });
    assert.equal(freeBlockedSpec.ok, false);
    if (!freeBlockedSpec.ok) {
      assert.equal(freeBlockedSpec.statusCode, 403);
      assert.equal(freeBlockedSpec.upgradeRequired, true);
    }
    const freeBlockedArt = await generateProjectPixelArt({
      user: FREE_USER,
      rawBody: { title: "Fast Diff Tool", description: "CLI diff monitor", visibility: "PUBLIC" },
      config: platformCfg,
      aiConfig: mockAiCfg,
      consumeQuota: async () => {
        quotaCalls += 1;
        return { ok: true, quota: { remaining: 1, limit: 2, windowDays: 30 } };
      },
    });
    assert.equal(freeBlockedArt.ok, false);
    if (!freeBlockedArt.ok) {
      assert.equal(freeBlockedArt.statusCode, 403);
      assert.equal(freeBlockedArt.upgradeRequired, true);
    }
    assert.equal(quotaCalls, 0, "Blocked non-Pro requests must never consume quota");

    // Private project blocked by default -> 403, without consuming quota
    const privateBlockedSpec = await expandProjectSpecDraft({
      user: PRO_USER,
      rawBody: { prompt: "- secret internal dashboard", visibility: "PRIVATE" },
      config: platformCfg,
      aiConfig: mockAiCfg,
      consumeQuota: async () => {
        quotaCalls += 1;
        return { ok: true, quota: { remaining: 11, limit: 12, windowDays: 30 } };
      },
    });
    assert.equal(privateBlockedSpec.ok, false);
    if (!privateBlockedSpec.ok) assert.equal(privateBlockedSpec.statusCode, 403);

    const privateBlockedArt = await generateProjectPixelArt({
      user: PRO_USER,
      rawBody: { title: "Secret Internal Dashboard", description: "Internal ops telemetry", visibility: "PRIVATE" },
      config: platformCfg,
      aiConfig: mockAiCfg,
      consumeQuota: async () => {
        quotaCalls += 1;
        return { ok: true, quota: { remaining: 1, limit: 2, windowDays: 30 } };
      },
    });
    assert.equal(privateBlockedArt.ok, false);
    if (!privateBlockedArt.ok) assert.equal(privateBlockedArt.statusCode, 403);
    assert.equal(quotaCalls, 0, "Blocked private-project requests must never consume quota");

    // Active Pro user on Public project succeeds, consumes quota, and yields a valid CreateProjectInput
    const pubSpec = await expandProjectSpecDraft({
      user: PRO_USER,
      rawBody: { prompt: "Terminal Pomodoro timer\n- keyboard shortcuts\n- desktop notifications", visibility: "PUBLIC" },
      config: platformCfg,
      aiConfig: mockAiCfg,
      consumeQuota: async () => {
        quotaCalls += 1;
        return { ok: true, quota: { remaining: 11, limit: 12, windowDays: 30 } };
      },
    });
    assert.equal(pubSpec.ok, true);
    assert.equal(quotaCalls, 1);
    if (pubSpec.ok) {
      assert.equal(pubSpec.quota?.remaining, 11);
      assert.equal(
        validateCreateProjectInput({ ...pubSpec.draft, visibility: "PUBLIC", bountyAmountCents: 0 }).ok,
        true,
      );
    }

    // Active Pro user on Public pixel art returns valid base64 PNG dataUrl
    const pubArt = await generateProjectPixelArt({
      user: PRO_USER,
      rawBody: { title: "Terminal Pomodoro Timer", description: "Keyboard-first timer with sound alerts", visibility: "PUBLIC" },
      config: platformCfg,
      aiConfig: mockAiCfg,
      consumeQuota: async () => ({ ok: true, quota: { remaining: 1, limit: 2, windowDays: 30 } }),
    });
    assert.equal(pubArt.ok, true);
    if (pubArt.ok) {
      assert.equal(pubArt.image.mimeType, "image/png");
      assert.ok(pubArt.image.dataUrl.startsWith("data:image/png;base64,"));
      assert.ok(pubArt.image.filename.endsWith("-8bit.png"));
      assert.equal(pubArt.quota?.remaining, 1);
    }

    // Per-user monthly quota enforces exact 30-day cap keyed strictly by userId (IP-independent)
    const nowMs = Date.parse("2026-12-27T21:00:00Z");
    const q1 = await enforcePerUserMonthlyQuota(
      { bucket: "ai-pixel-art-monthly", userId: "user_quota_test", maxRequests: 2, featureLabel: "8-bit art", nowMs },
      async () => null,
    );
    assert.equal(q1.ok, true);
    if (q1.ok) assert.equal(q1.remaining, 1);
    const q2 = await enforcePerUserMonthlyQuota(
      { bucket: "ai-pixel-art-monthly", userId: "user_quota_test", maxRequests: 2, featureLabel: "8-bit art", nowMs: nowMs + 1000 },
      async () => null,
    );
    assert.equal(q2.ok, true);
    if (q2.ok) assert.equal(q2.remaining, 0);
    const q3 = await enforcePerUserMonthlyQuota(
      { bucket: "ai-pixel-art-monthly", userId: "user_quota_test", maxRequests: 2, featureLabel: "8-bit art", nowMs: nowMs + 2000 },
      async () => null,
    );
    assert.equal(q3.ok, false);
    if (!q3.ok) {
      assert.equal(q3.response.status, 429);
      const body = (await q3.response.json()) as { quota?: { remaining: number; limit: number } };
      assert.equal(body.quota?.remaining, 0);
      assert.equal(body.quota?.limit, 2);
    }

    // Explicit AI_ALLOW_PRIVATE_PROJECTS=true + AI_REQUIRE_PRO=false unlocks PRIVATE for free accounts too
    const openPrivateCfg = { ...mockAiCfg, allowPrivateProjects: true, requirePro: false };
    const privOk = await expandProjectSpecDraft({
      user: FREE_USER,
      rawBody: { prompt: "- internal dashboard with audit trail", visibility: "PRIVATE" },
      config: platformCfg,
      aiConfig: openPrivateCfg,
    });
    assert.equal(privOk.ok, true);

    // Extract fenced JSON but never substitute invented requirements for an empty response.
    assert.deepEqual(extractJsonObjectFromText('Here you go:\n```json\n{"ok":true}\n```'), { ok: true });
    assert.throws(() => normalizeExpandedSpecOutput({}, { prompt: "fast cache" }), /Incomplete/);
  });

  it("wires CSRF, auth, rate limiting, monthly quotas, no-store headers, and opt-in Pro composer controls", () => {
    for (const rel of ["../src/app/api/ai/expand-spec/route.ts", "../src/app/api/ai/pixel-art/route.ts"]) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      assert.match(src, /validateSameOriginMutation/);
      assert.match(src, /getCurrentEntitlementUser/);
      assert.match(src, /enforceWriteRateLimit/);
      assert.match(src, /enforcePerUserMonthlyQuota/);
      assert.match(src, /readBoundedJsonBody/);
      assert.match(src, /private, no-store, max-age=0/);
    }

    const composerSrc = readFileSync(new URL("../src/components/QuickAddComposer.tsx", import.meta.url), "utf8");
    assert.match(composerSrc, /aiSpecAssistEnabled/);
    assert.match(composerSrc, /aiPixelArtEnabled/);
    assert.match(composerSrc, /aiAllowPrivateProjects/);
    assert.match(composerSrc, /aiRequirePro/);
    assert.match(composerSrc, /Upgrade to Pro/);
    assert.match(composerSrc, /handleUndoAiExpand/);
    assert.match(composerSrc, /\[image-rendering:pixelated\]/);
    assert.match(composerSrc, /\/api\/ai\/expand-spec/);
    assert.match(composerSrc, /\/api\/ai\/pixel-art/);
    // Must decode base64 locally without fetch(dataUrl) so strict CSP connect-src 'self' never blocks it
    assert.match(composerSrc, /atob\(/);
    assert.doesNotMatch(composerSrc, /fetch\(json\.image\.dataUrl\)/);

    const proPanelSrc = readFileSync(new URL("../src/components/ProMembershipPanel.tsx", import.meta.url), "utf8");
    assert.match(proPanelSrc, /aiSpecAssistEnabled/);
    assert.match(proPanelSrc, /aiPixelArtEnabled/);

    // Opt-in description replacement preserves authored description by default and replaces only when requested
    const baseDraft = {
      title: "Short CLI",
      description: "One-line summary.",
      deliverable: "",
      tagsText: "",
      requirements: [{ title: "Keep existing item", priority: "MUST_HAVE" as const }],
    };
    const expanded = {
      title: "Expanded CLI",
      description: "## Overview\nMuch fuller Markdown spec with concrete acceptance criteria.",
      deliverable: "CLI binary + tests",
      tags: ["cli"],
      requirements: [{ title: "Add dry-run flag", priority: "MUST_HAVE" as const }],
    };
    assert.equal(mergeSuggestion(baseDraft, expanded).description, "One-line summary.");
    assert.equal(
      mergeSuggestion(baseDraft, expanded, { replaceDescription: true }).description,
      expanded.description,
    );
    assert.match(composerSrc, /includeExpandedDescription/);
    assert.match(composerSrc, /Also replace existing description with expanded Markdown/);
    // Provider-agnostic composer copy (no Gemini / free-tier specific callout), no literal \n in placeholder, working /privacy link
    assert.doesNotMatch(composerSrc, /Google Gemini Developer API|free tier/i);
    assert.doesNotMatch(composerSrc, /placeholder="[^"]*\\n/);
    assert.match(composerSrc, /href="\/privacy"\s+target="_blank"\s+rel="noopener noreferrer"/);
    assert.match(composerSrc, /Draft Full Spec with AI/);
    assert.match(composerSrc, /Expand Draft with AI/);

    const modalSrc = readFileSync(new URL("../src/components/ComposerModal.tsx", import.meta.url), "utf8");
    assert.match(modalSrc, /popstate/);
    assert.match(modalSrc, /closest\?\.\("a\[href\]"\)/);

    // 8-bit profile avatar creator wired next to icons + strict PNG data URL validation
    const profilePanelSrc = readFileSync(new URL("../src/components/ProfileSettingsPanel.tsx", import.meta.url), "utf8");
    assert.match(profilePanelSrc, /8-Bit Art/);
    assert.match(profilePanelSrc, /Roll Instant 8-Bit/);
    assert.match(profilePanelSrc, /Generate with AI/);
    assert.match(profilePanelSrc, /mode:\s*"avatar"/);
    const avatarSrc = readFileSync(new URL("../src/components/UserAvatar.tsx", import.meta.url), "utf8");
    assert.match(avatarSrc, /isSafeAvatarPngDataUrl/);
    assert.match(avatarSrc, /\[image-rendering:pixelated\]/);
  });

  it("validates compact 8-bit PNG avatar data URLs and generates avatar-sized PNGs via mode='avatar'", async () => {
    const avatarPng = encodePixelArtPng(buildMockPixelArtGrid("cyan robot avatar"), { targetSize: 128 });
    const validDataUrl = `data:image/png;base64,${Buffer.from(avatarPng).toString("base64")}`;
    assert.equal(isSafeAvatarPngDataUrl(validDataUrl), true);
    assert.equal(isValidAvatarImage(validDataUrl), true);

    // Reject SVG, non-PNG magic bytes, malformed base64, and oversized payloads
    assert.equal(isSafeAvatarPngDataUrl("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="), false);
    assert.equal(isSafeAvatarPngDataUrl("data:image/png;base64,AAAA"), false);
    assert.equal(isValidAvatarImage(`data:image/png;base64,iVBORw0KGgo${"A".repeat(9000)}`), false);

    // mode="avatar" succeeds even if project R2 uploads are disabled and produces a valid avatar PNG
    const platformNoUploads = loadConfig({ PLATFORM_MODE: "hosted", IMAGE_UPLOADS_ENABLED: "false" });
    const mockAiCfg = loadAiAssistConfig({
      NODE_ENV: "development",
      AI_PIXEL_ART_ENABLED: "true",
      AI_IMAGE_PROVIDER: "mock",
    });
    const avatarRes = await generateProjectPixelArt({
      user: PRO_USER,
      rawBody: { mode: "avatar", title: "Cyan pixel robot", description: "Friendly 8-bit robot", visibility: "PUBLIC" },
      config: platformNoUploads,
      aiConfig: mockAiCfg,
    });
    assert.equal(avatarRes.ok, true);
    if (avatarRes.ok) {
      assert.equal(isSafeAvatarPngDataUrl(avatarRes.image.dataUrl), true);
    }
  });
});
