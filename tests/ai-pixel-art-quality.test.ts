import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import {
  buildPaletteKeyMap,
  getPaletteHexSet,
  resolveRequestedPalette,
} from "../src/lib/ai/palettes.ts";
import {
  buildMockPixelArtGrid,
  encodePixelArtPng,
  validatePixelArtGridSpec,
} from "../src/lib/ai/pixel-art-png.ts";
import { createAiProviderAdapter } from "../src/lib/ai/providers.ts";
import { generateProjectPixelArt } from "../src/lib/ai/service.ts";
import { normalizeAvatarPng } from "../src/lib/avatar-png.ts";
import { loadConfig } from "../src/lib/config.ts";
import { isSafeAvatarPngDataUrl } from "../src/lib/profile-service.ts";

const user = {
  id: "u_pilot",
  email: "pilot@example.invalid",
  username: "pilot",
  emailVerified: new Date(),
  role: "USER" as const,
  accountTier: "PRO" as const,
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: true,
};

const config = loadConfig({ PLATFORM_MODE: "hosted", IMAGE_UPLOADS_ENABLED: "true" });
const aiConfig = loadAiAssistConfig({
  NODE_ENV: "production",
  AI_SPEC_ASSIST_ENABLED: "true",
  AI_PIXEL_ART_ENABLED: "true",
  AI_SPEC_PROVIDER: "gemini",
  GEMINI_API_KEY: "fixture",
  AI_IMAGE_PROVIDER: "pixel-grid",
});

function makeValid32x32(palette = buildPaletteKeyMap(resolveRequestedPalette("Arcade Cyan")!)) {
  const rows: string[] = [];
  for (let y = 0; y < 32; y++) {
    let line = "";
    for (let x = 0; x < 32; x++) {
      if (y < 4 || y >= 28 || x < 4 || x >= 28) line += ".";
      else if (y < 8 || y >= 24 || x < 8 || x >= 24) line += "f";
      else if ((x + y) % 3 === 0) line += "h";
      else if ((x + y) % 2 === 0) line += "a";
      else line += "b";
    }
    rows.push(line);
  }
  return { palette, rows, altText: "Crisp 32x32 cyan pixel emblem" };
}

describe("32x32 pixel-art engine, strict validation, palette enforcement, and diagnostics", () => {
  it("encodes valid 32x32 pixel grids into 128x128 avatar PNGs within profile limits", () => {
    const cyan = resolveRequestedPalette("Arcade Cyan")!;
    const raw = makeValid32x32(buildPaletteKeyMap(cyan));
    const validated = validatePixelArtGridSpec(raw, {
      allowedPaletteColors: getPaletteHexSet(cyan),
    });
    assert.equal(validated.ok, true);
    if (!validated.ok) return;
    assert.equal(validated.spec.size, 32);

    const png = encodePixelArtPng(validated.spec, { targetSize: 128 });
    const dataUrl = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    assert.equal(isSafeAvatarPngDataUrl(dataUrl), true);
    assert.ok(normalizeAvatarPng(dataUrl), "32x32 avatar PNG must pass strict chunk normalization");

    const mockGrid = buildMockPixelArtGrid("retro-rocket");
    assert.equal(mockGrid.size, 32);
  });

  it("rejects ragged rows, unknown palette keys, blank grids, and off-palette colors without silent repair", () => {
    const cyan = resolveRequestedPalette("Arcade Cyan")!;
    const palette = buildPaletteKeyMap(cyan);

    // 1. Blank single-color grid
    const blank = { palette, rows: Array(32).fill(".".repeat(32)), altText: "Blank" };
    assert.equal(validatePixelArtGridSpec(blank).ok, false);

    // 2. Unknown characters (previously silently replaced with background!)
    const unknownChars = { palette, rows: Array(32).fill("?".repeat(32)), altText: "Garbage" };
    assert.equal(validatePixelArtGridSpec(unknownChars).ok, false);

    // 3. Ragged row length
    const ragged = makeValid32x32(palette);
    ragged.rows[10] = "....";
    assert.equal(validatePixelArtGridSpec(ragged).ok, false);

    // 4. Off-palette color when named palette is enforced
    const offPalette = makeValid32x32({ ...palette, a: "#ff00ff" });
    const check = validatePixelArtGridSpec(offPalette, {
      allowedPaletteColors: getPaletteHexSet(cyan),
    });
    assert.equal(check.ok, false);
  });

  it("uses dedicated avatar system prompt, injects hex palette, and refunds quota on malformed output", async () => {
    let seenSystemPrompt = "";
    let seenUserPrompt = "";
    const badAdapter = createAiProviderAdapter(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        systemInstruction?: { parts?: Array<{ text?: string }> };
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      seenSystemPrompt = body.systemInstruction?.parts?.[0]?.text ?? "";
      seenUserPrompt = body.contents?.[0]?.parts?.[0]?.text ?? "";
      // Provider returns malformed garbage rows that used to silently turn blank
      const malformed = {
        palette: { ".": "#0b1120", a: "#38bdf8" },
        rows: Array(32).fill("zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz"),
        altText: "Broken output",
      };
      return Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify(malformed) }] } }],
      });
    });

    let refunded = false;
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (msg?: unknown) => warnings.push(String(msg ?? ""));
    try {
      const result = await generateProjectPixelArt({
        user,
        config,
        aiConfig,
        adapter: badAdapter,
        rawBody: {
          mode: "avatar",
          title: "Secret cyan otter mascot",
          styleHint: "Arcade Cyan",
          visibility: "PUBLIC",
        },
        consumeQuota: async () => ({
          ok: true,
          quota: { remaining: 59, limit: 60, windowDays: 30, resetAt: "2027-01-27T00:00:00.000Z" },
          release: async () => {
            refunded = true;
          },
        }),
      });

      assert.equal(result.ok, false);
      assert.equal(result.statusCode, 502);
      assert.equal(refunded, true, "Malformed pixel grid MUST refund monthly quota");
    } finally {
      console.warn = origWarn;
    }

    assert.match(seenSystemPrompt, /profile avatar/i);
    assert.doesNotMatch(seenSystemPrompt, /software project/i);
    assert.match(seenSystemPrompt, /32x32/);
    assert.match(seenUserPrompt, /#38bdf8/);

    // Verify non-PII structured diagnostic log was emitted without leaking prompt text
    assert.ok(warnings.length >= 1);
    const diag = JSON.parse(warnings[0]!) as Record<string, unknown>;
    assert.equal(diag.event, "ai.generation");
    assert.equal(diag.action, "pixel-art");
    assert.equal(diag.mode, "avatar");
    assert.equal(diag.errorCode, "invalid_pixel_grid");
    assert.equal(diag.refunded, true);
    assert.ok(!warnings[0]!.includes("Secret cyan otter mascot"), "Diagnostic log must never include prompt text");
  });

  it("fixes ProjectImagesManager response key and wires quota balance, reset time, and preview tray", () => {
    const imagesMgr = readFileSync(new URL("../src/components/ProjectImagesManager.tsx", import.meta.url), "utf8");
    assert.match(imagesMgr, /json\?\.image\?\.dataUrl/);
    assert.doesNotMatch(imagesMgr, /json\?\.art\?\.dataUrl/);

    const profilePanel = readFileSync(new URL("../src/components/ProfileSettingsPanel.tsx", import.meta.url), "utf8");
    assert.match(profilePanel, /Recent Previews \(click to compare\)/);
    assert.match(profilePanel, /avatarQuotaRemaining/);
    assert.match(profilePanel, /avatarQuotaResetAt/);

    const rateLimit = readFileSync(new URL("../src/lib/write-rate-limit.ts", import.meta.url), "utf8");
    assert.match(rateLimit, /"ai-pixel-art":\s*\{\s*maxRequests:\s*10,\s*windowMinutes:\s*60\s*\}/);
    assert.match(rateLimit, /resetAt:\s*new Date\(decision\.resetAtMs\)\.toISOString\(\)/);
  });
});

describe("avatar incident regression", () => {
  const rawBody = { mode: "avatar", visibility: "PUBLIC", title: "synthetic-private-idea", styleHint: "Synth Violet" };
  const grid = makeValid32x32();
  const grouped = grid.rows.map(r => r.match(/.{8}/g)!.join(" "));
  const response = (shape: unknown) => Response.json({
    candidates: [{ content: { parts: [{ text: JSON.stringify(shape) }] } }],
  });

  it("asks for 32 rows, renders the chosen theme on the server and validates every PNG", async () => {
    for (const theme of ["Arcade Cyan", "Synth Violet", "Emerald CRT", "Sunset Ember"]) {
      const palette = buildPaletteKeyMap(resolveRequestedPalette(theme)!);
      let calls = 0;
      const adapter = createAiProviderAdapter(async (_url, init) => {
        calls++;
        const body = JSON.parse(String(init?.body));
        const schema = body.generationConfig.responseJsonSchema;
        assert.equal(schema.properties.rows.minItems, 32);
        assert.equal(schema.properties.rows.maxItems, 32);
        assert.equal(schema.additionalProperties, false);
        assert.deepEqual(schema.required, ["rows", "altText"]);
        assert.doesNotMatch(body.systemInstruction.parts[0].text, /#[a-f0-9]{6}/i);
        assert.ok(body.contents[0].parts[0].text.includes(JSON.stringify(palette)));
        return response({ rows: grouped, altText: "Synthetic mascot" });
      });
      const generated = await adapter.generatePixelArt({ mode: "avatar", styleHint: theme, title: "owl", description: "" }, aiConfig);
      const expected = encodePixelArtPng({ rows: grid.rows, palette, size: 32, altText: "Synthetic mascot" }, { targetSize: 128 });
      assert.deepEqual(generated.bytes, expected);
      assert.ok(normalizeAvatarPng("data:image/png;base64," + Buffer.from(generated.bytes).toString("base64")));
      assert.equal(calls, 1);
    }
  });

  it("distinguishes outages and bad grids, refunds exactly once and never silently retries", async () => {
    const cases: Array<[string, () => Response]> = [
      ["provider_http_503", () => new Response(rawBody.title, { status: 503 })],
      ["invalid_pixel_grid", () => response({ rows: grouped.slice(1) })],
      ["invalid_pixel_grid", () => response({ rows: ["?", ...grouped.slice(1)] })],
      ["invalid_pixel_grid", () => response({ rows: ["?".repeat(32), ...grouped.slice(1)] })],
      ["invalid_pixel_grid", () => response({ rows: grouped, palette: { a: "#ffffff" } })],
      ["blank_pixel_grid", () => response({ rows: Array(32).fill(".".repeat(32)) })],
    ];
    for (const [code, reply] of cases) {
      const logs: string[] = [];
      let releases = 0, calls = 0;
      const warn = console.warn;
      try {
        console.warn = s => logs.push(String(s));
        const result = await generateProjectPixelArt({
          user, config, aiConfig, rawBody,
          adapter: createAiProviderAdapter(async () => { calls++; return reply(); }),
          consumeQuota: async () => ({ ok: true, quota: { remaining: 57, limit: 60, windowDays: 30 },
            release: async () => { releases++; } }),
        });
        assert(!result.ok);
        const down = code === "provider_http_503";
        assert.equal(result.statusCode, down ? 503 : 502);
        assert.match(result.error, down ? /temporarily unavailable/ : /image checks/);
        assert.match(result.error, /monthly credit was restored/);
        assert.equal(releases, 1);
        assert.equal(calls, 1);
        assert.equal(logs.length, 1);
        assert.equal(JSON.parse(logs[0]!).errorCode, code);
        assert.equal(JSON.parse(logs[0]!).quotaRemaining, 58);
        assert(!JSON.stringify([result, logs]).includes(rawBody.title));
      } finally { console.warn = warn; }
    }
  });
});
