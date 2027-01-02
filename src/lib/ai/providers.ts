/**
 * Provider-agnostic HTTP adapters for AI spec expansion and 8-bit pixel art.
 *
 * Uses native Node 22 fetch() with strict timeouts and zero third-party SDK
 * dependencies. Supports OpenAI, Azure OpenAI, Google Gemini, Anthropic Claude,
 * OpenAI-compatible gateways, a `pixel-grid` text-to-PNG renderer, and `mock`.
 */

import { readBoundedJsonBody } from "../request-body.ts";
import { detectAllowedImageFormat, MAX_PROJECT_IMAGE_BYTES, type AllowedImageMime } from "../image-storage.ts";
import { sanitizeImageAltText } from "../images-service.ts";
import type { RequirementDraftInput } from "../validation.ts";
import type { AiAssistConfig } from "./config.ts";
import { avatarTheme } from "./retro-themes.ts";
import { AVATAR_SCENE_PROMPT, AVATAR_SCENE_SCHEMA, renderAvatarScene } from "./avatar-scene.ts";
import { RETRO_AVATAR_PALETTES, buildPaletteKeyMap, getPaletteHexSet, resolveRequestedPalette } from "./palettes.ts";
import { buildMockPixelArtGrid, encodePixelArtPng, validatePixelArtGridSpec } from "./pixel-art-png.ts";

export const AVATAR_MODEL = "black-forest-labs/flux-3-image-klein";

export interface SpecExpansionInput {
  prompt: string;
  currentTitle?: string;
  currentDescription?: string;
  currentDeliverable?: string;
  currentTags?: string[];
  currentRequirements?: RequirementDraftInput[];
}

export interface ExpandedSpecDraft {
  title: string;
  description: string;
  deliverable: string;
  tags: string[];
  requirements: RequirementDraftInput[];
}

export interface PixelArtInput {
  title: string;
  description: string;
  styleHint?: string;
  mode?: "project" | "avatar";
}

export interface GeneratedPixelArt {
  bytes: Uint8Array;
  mimeType: AllowedImageMime;
  ext: "png" | "jpg" | "webp" | "gif";
  altText: string;
}

export interface AiProviderAdapter {
  expandSpec(input: SpecExpansionInput, config: AiAssistConfig): Promise<ExpandedSpecDraft>;
  generatePixelArt(input: PixelArtInput, config: AiAssistConfig): Promise<GeneratedPixelArt>;
}

const SPEC_SYSTEM_PROMPT = [
  "You are a concise, practical software product architect helping a user expand a short idea or bulleted list into a clear, buildable software requirements specification.",
  "Return ONLY valid JSON (no markdown fences, no commentary) with this exact shape:",
  "{",
  '  "title": "Concise 4-100 char project title",',
  '  "description": "Structured Markdown context with ## Overview, ## Target Users, and ## Success Criteria (150-1800 chars, plain Markdown only, no raw HTML)",',
  '  "deliverable": "Concrete expected deliverable (e.g. Open-source CLI + README + automated tests)",',
  '  "tags": ["lowercase-tag", "up-to-6-tags"],',
  '  "requirements": [',
  '    { "title": "Testable requirement statement (10-180 chars)", "priority": "MUST_HAVE" | "NICE_TO_HAVE" }',
  "  ]",
  "}",
  "Include 5 to 9 crisp, non-overlapping requirements (mostly MUST_HAVE, 1-3 NICE_TO_HAVE). Suggest additions only. The editor keeps every existing requirement. Do not invent facts or claim verified results.",
].join("\n");

const PROJECT_PIXEL_GRID_SYSTEM_PROMPT = [
  "You are a retro 8-bit pixel artist creating a detailed, immediately recognizable 32x32 pixel-art cover illustration for a software project.",
  "Return ONLY valid JSON (no markdown fences, no commentary) with this exact shape:",
  "{",
  '  "palette": { ".": "#0b1120", "d": "#0f172a", "f": "#1e293b", "s": "#0284c7", "a": "#38bdf8", "b": "#34d399", "h": "#f8fafc" },',
  '  "rows": [32 strings, each EXACTLY 32 single-character palette keys],',
  '  "altText": "Accessible 1-sentence description of the 8-bit pixel art (20-140 chars)"',
  "}",
  "Rules: Every row MUST have length 32 and use ONLY keys declared in palette. Fill 35-70% of the canvas with a bold, centered subject with clear dark outlines, shading, and crisp highlights. Zero text or letters inside the art.",
].join("\n");

function extractBalancedJsonObjects(text: string): string[] {
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}" && depth > 0) {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }
  return candidates;
}

export function extractJsonObjectFromText(rawText: string): unknown {
  const trimmed = rawText.trim();
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const block = match[1]?.trim();
    if (!block) continue;
    try {
      const parsed = JSON.parse(block);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // Try next block or fallback scanner below.
    }
  }

  try {
    return JSON.parse(trimmed);
  } catch {
    for (const candidate of extractBalancedJsonObjects(trimmed)) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      } catch {
        // Ignore stray prose braces like "{offline CLI}" and keep scanning.
      }
    }
    throw new Error("AI response did not contain a valid JSON object.");
  }
}

export function normalizeExpandedSpecOutput(
  raw: unknown,
  fallback: SpecExpansionInput,
): ExpandedSpecDraft {
  if (!raw || typeof raw !== "object") {
    throw new Error("AI spec response must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;

  const rawTitle = typeof obj.title === "string" ? obj.title.replace(/\s+/g, " ").trim() : "";
  const rawDesc = typeof obj.description === "string" ? obj.description.trim() : "";
  const rawDeliverable = typeof obj.deliverable === "string" ? obj.deliverable.replace(/\s+/g, " ").trim() : "";

  const rawTags = Array.isArray(obj.tags) ? obj.tags : fallback.currentTags ?? [];
  const tags = Array.from(
    new Set(
      rawTags
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, ""))
        .filter((t) => t.length >= 2 && t.length <= 28),
    ),
  ).slice(0, 6);

  const rawReqs = Array.isArray(obj.requirements) ? obj.requirements : [];
  const seenReqTitles = new Set((fallback.currentRequirements ?? []).map(r => r.title.trim().replace(/\s+/g, " ").toLowerCase()));
  const requirements: RequirementDraftInput[] = [];
  for (const item of rawReqs) {
    if (requirements.length >= 12) break;
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const reqTitle = typeof rec.title === "string" ? rec.title.replace(/\s+/g, " ").trim().slice(0, 240) : "";
    if (reqTitle.length < 3) continue;
    const dedupeKey = reqTitle.toLowerCase();
    if (seenReqTitles.has(dedupeKey)) continue;
    seenReqTitles.add(dedupeKey);
    const rawPriority =
      typeof rec.priority === "string"
        ? rec.priority.trim().toUpperCase().replace(/[\s-]+/g, "_")
        : "";
    if (rawPriority !== "NICE_TO_HAVE" && rawPriority !== "MUST_HAVE") throw new Error("Unknown priority");
    const priority = rawPriority;
    requirements.push({ title: reqTitle, priority });
  }

  if (rawTitle.length < 4 || rawDesc.length < 10 || rawDeliverable.length < 4 ||
      !rawReqs.some(r => typeof r?.title === "string" && r.title.trim().length >= 3)) {
    throw new Error("Incomplete AI proposal");
  }

  if (fallback.currentTitle && fallback.currentDescription && fallback.currentDeliverable &&
      (fallback.currentTags?.length || !tags.length) &&
      (!requirements.length || fallback.currentRequirements?.length === 50)) {
    throw new Error("Empty AI proposal");
  }
  return {
    title: rawTitle.slice(0, 140),
    description: rawDesc.slice(0, 6000),
    deliverable: rawDeliverable.slice(0, 400),
    tags,
    requirements: [...(fallback.currentRequirements ?? []), ...requirements].slice(0, 50),
  };
}

export function buildSpecUserPrompt(input: SpecExpansionInput): string {
  const parts: string[] = [];
  if (input.prompt.trim()) {
    parts.push(`User notes / rough bullets:\n${input.prompt.trim()}`);
  }
  if (input.currentTitle?.trim()) {
    parts.push(`Current title: ${input.currentTitle.trim()}`);
  }
  if (input.currentDescription?.trim()) {
    parts.push(`Current description:\n${input.currentDescription.trim()}`);
  }
  if (input.currentDeliverable?.trim()) {
    parts.push(`Current deliverable: ${input.currentDeliverable.trim()}`);
  }
  if (input.currentRequirements && input.currentRequirements.length > 0) {
    const bullets = input.currentRequirements
      .map((r) => `- [${r.priority}] ${r.title}`)
      .join("\n");
    parts.push(`Existing requirements:\n${bullets}`);
  }
  if (input.currentTags && input.currentTags.length > 0) {
    parts.push(`Existing tags: ${input.currentTags.join(", ")}`);
  }
  return parts.join("\n\n");
}

export function buildPixelArtPrompt(input: PixelArtInput): string {
  const requestedPalette = resolveRequestedPalette(input.styleHint) ?? (input.mode === "avatar" ? RETRO_AVATAR_PALETTES[0]! : null);
  const paletteInstruction = requestedPalette
    ? `${input.mode === "avatar" ? "Use this ink map. Return layers only with altText" : "Use ONLY this exact palette object verbatim"} (${requestedPalette.name}): ${JSON.stringify(buildPaletteKeyMap(requestedPalette))}`
    : null;

  if (input.mode === "avatar") {
    const parts = [
      "Create a crisp, expressive retro 8-bit pixel art square profile avatar (32x32 pixel grid, clean dark background, centered character/creature/emblem inside a circular-safe frame, strong silhouette + shading + highlights, zero text, zero letters, zero watermarks).",
      `Avatar subject: ${input.title.trim()}`,
    ];
    if (input.description.trim() && input.description.trim() !== input.title.trim()) {
      parts.push(`Details: ${input.description.trim().slice(0, 460)}`);
    }
    if (paletteInstruction) {
      parts.push(paletteInstruction);
    } else if (input.styleHint?.trim()) {
      parts.push(`Color / style hint: ${input.styleHint.trim().slice(0, 120)}`);
    }
    return parts.join("\n");
  }
  const parts = [
    "Create a crisp, charming retro 8-bit pixel art cover illustration (32x32 pixel grid, NES / Game Boy Color inspired, clean dark slate background, bold centered iconic subject with shading and highlights, zero text, zero letters, zero watermarks).",
    `Project title: ${input.title.trim()}`,
    `Project description: ${input.description.trim().slice(0, 600)}`,
  ];
  if (paletteInstruction) {
    parts.push(paletteInstruction);
  } else if (input.styleHint?.trim()) {
    parts.push(`Extra visual style hint: ${input.styleHint.trim().slice(0, 160)}`);
  }
  return parts.join("\n");
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  fetchImpl: typeof fetch = fetch,
  maxBytes = 128 * 1024,
): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, {
    ...init,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
    cache: "no-store",
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new Error(`AI provider returned HTTP ${res.status}.`);
  }
  if (!res.body || Number(res.headers.get("Content-Length")) > maxBytes) {
    void res.body?.cancel().catch(() => {});
    throw new Error("Missing or oversized AI response");
  }
  const parsed = await readBoundedJsonBody(res, { maxBytes });
  if (!parsed.ok) throw new Error("Invalid AI response");
  const data = parsed.value;
  if (!data || typeof data !== "object") {
    throw new Error("AI provider returned an unexpected response payload.");
  }
  return data as Record<string, unknown>;
}

async function invokeTextModel(params: {
  avatarScene?: boolean;
  systemPrompt: string;
  userPrompt: string;
  config: AiAssistConfig;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const { systemPrompt, userPrompt, config, fetchImpl = fetch } = params;
  const provider = config.specProvider;
  if (!provider || provider === "mock") {
    throw new Error("No live text AI provider configured.");
  }
  const apiKey = config.specApiKey;
  if (!apiKey) {
    throw new Error("AI provider API key is missing.");
  }

  if (provider === "openai" || provider === "openai-compatible") {
    const base = provider === "openai" ? (config.specBaseUrl ?? "https://api.openai.com/v1") : config.specBaseUrl!;
    const data = await fetchJsonWithTimeout(
      `${base}/chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: config.specModel,
          temperature: 0.3,
          max_tokens: 1800,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
      },
      config.timeoutMs,
      fetchImpl,
    );
    const choices = data.choices as Array<{ message?: { content?: string } }> | undefined;
    const text = choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("AI provider returned empty text content.");
    }
    return text;
  }

  if (provider === "azure-openai") {
    const base = config.specBaseUrl!;
    const url = `${base}/openai/deployments/${encodeURIComponent(config.specModel)}/chat/completions?api-version=${encodeURIComponent(config.azureApiVersion)}`;
    const data = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "api-key": apiKey,
        },
        body: JSON.stringify({
          temperature: 0.3,
          max_tokens: 1800,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user", content: userPrompt },
          ],
        }),
      },
      config.timeoutMs,
      fetchImpl,
    );
    const choices = data.choices as Array<{ message?: { content?: string } }> | undefined;
    const text = choices?.[0]?.message?.content;
    if (typeof text !== "string" || !text.trim()) {
      throw new Error("Azure OpenAI returned empty text content.");
    }
    return text;
  }

  if (provider === "gemini") {
    const base = config.specBaseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
    const url = `${base}/models/${encodeURIComponent(config.specModel)}:generateContent`;
    const data = await fetchJsonWithTimeout(
      url,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: [{ role: "user", parts: [{ text: userPrompt }] }],
          generationConfig: {
            maxOutputTokens: 1800,
            responseMimeType: "application/json",
            ...(params.avatarScene ? { responseJsonSchema: AVATAR_SCENE_SCHEMA } : {}),
          },
        }),
      },
      config.timeoutMs,
      fetchImpl,
    );
    const candidates = data.candidates as Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }> | undefined;
    const text = candidates?.[0]?.content?.parts?.filter(p => !p.thought).map((p) => p.text ?? "").join("") ?? "";
    if (!text.trim()) {
      throw new Error("Gemini returned empty text content.");
    }
    return text;
  }

  if (provider === "anthropic") {
    const base = config.specBaseUrl ?? "https://api.anthropic.com/v1";
    const data = await fetchJsonWithTimeout(
      `${base}/messages`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model: config.specModel,
          max_tokens: 1800,
          temperature: 0.3,
          system: systemPrompt,
          messages: [{ role: "user", content: userPrompt }],
        }),
      },
      config.timeoutMs,
      fetchImpl,
    );
    const content = data.content as Array<{ type?: string; text?: string }> | undefined;
    const text = content?.find((c) => c.type === "text")?.text ?? "";
    if (!text.trim()) {
      throw new Error("Anthropic returned empty text content.");
    }
    return text;
  }

  throw new Error(`Unsupported AI spec provider: ${String(provider)}`);
}

function buildMockExpandedSpec(input: SpecExpansionInput): ExpandedSpecDraft {
  const lines = input.prompt
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•\d.)\s]+/, "").trim())
    .filter((line) => line.length >= 3);

  const seedTitle = input.currentTitle?.trim() || lines[0] || "Structured Software Spec";
  const title = seedTitle.length < 4 ? "Project draft" : seedTitle.slice(0, 120);

  const bulletReqs: RequirementDraftInput[] = [];
  for (const existing of input.currentRequirements ?? []) {
    if (existing.title.trim().length >= 3) {
      bulletReqs.push({ title: existing.title.trim(), priority: existing.priority });
    }
  }
  for (const line of lines.slice(input.currentTitle?.trim() ? 0 : 1, 6)) {
    if (!bulletReqs.some((r) => r.title.toLowerCase() === line.toLowerCase())) {
      bulletReqs.push({ title: line.slice(0, 200), priority: "MUST_HAVE" });
    }
  }
  if (bulletReqs.length < 3) {
    bulletReqs.push(
      { title: "Provide a clear setup guide and reproducible local run command", priority: "MUST_HAVE" },
      { title: "Include automated verification tests covering core edge cases", priority: "MUST_HAVE" },
      { title: "Expose clean export or CLI output suitable for team workflows", priority: "NICE_TO_HAVE" },
    );
  }

  const description = [
    "## Overview",
    input.currentDescription?.trim() ||
      `Build **${title}** with clear, testable acceptance criteria so builders can propose comparable implementations.`,
    "",
    "## Scope & Context",
    lines.length > 0
      ? lines.map((l) => `- ${l}`).join("\n")
      : "- Focused initial release covering all must-have requirements with minimal dependencies.",
    "",
    "## Success Criteria",
    "- Every `MUST_HAVE` requirement is verifiable from a clean install.",
    "- Clear documentation explains installation, configuration, and trade-offs.",
  ].join("\n");

  const deliverable =
    input.currentDeliverable?.trim() ||
    "Public repository or runnable demo with documentation and automated tests";

  const tags = Array.from(
    new Set([
      ...(input.currentTags ?? []),
      ...title
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((w) => w.length >= 3 && !["with", "from", "that", "this", "build", "create"].includes(w)),
    ]),
  ).slice(0, 5);

  return normalizeExpandedSpecOutput(
    { title, description, deliverable, tags, requirements: bulletReqs },
    input,
  );
}

function validateGeneratedImageBytes(bytes: Uint8Array, altText: string): GeneratedPixelArt {
  if (bytes.length === 0 || bytes.length > MAX_PROJECT_IMAGE_BYTES) {
    throw new Error("Generated image exceeded allowed size limits.");
  }
  const detected = detectAllowedImageFormat(bytes);
  if (!detected) {
    throw new Error("AI image provider returned unsupported or invalid image bytes.");
  }
  const cleanAlt = sanitizeImageAltText(altText).slice(0, 200);
  return {
    bytes,
    mimeType: detected.mimeType,
    ext: detected.ext,
    altText: cleanAlt.length >= 3 ? cleanAlt : "Retro 8-bit pixel art project illustration",
  };
}

function decodeImage(value: unknown): Uint8Array {
  if (typeof value !== "string" || !value || value.length > 4 * Math.ceil(MAX_PROJECT_IMAGE_BYTES / 3)) {
    throw new Error("Invalid image encoding");
  }
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error("Invalid image encoding");
  return bytes;
}

export function createAiProviderAdapter(fetchImpl: typeof fetch = fetch): AiProviderAdapter {
  return {
    async expandSpec(input, config) {
      if (!config.specAssistEnabled) throw new Error("Spec generation disabled");
      if (config.specProvider === "mock") {
        return buildMockExpandedSpec(input);
      }
      const rawText = await invokeTextModel({
        systemPrompt: SPEC_SYSTEM_PROMPT,
        userPrompt: buildSpecUserPrompt(input),
        config,
        fetchImpl,
      });
      const parsed = extractJsonObjectFromText(rawText);
      return normalizeExpandedSpecOutput(parsed, input);
    },

    async generatePixelArt(input, config) {
      if (!config.pixelArtEnabled) throw new Error("Art generation disabled");
      const isAvatar = input.mode === "avatar";
      const targetSize = isAvatar ? 128 : 384;
      const fallbackAlt = isAvatar
        ? `Retro 8-bit pixel art avatar for ${sanitizeImageAltText(input.title)}`.slice(0, 180)
        : `Retro 8-bit pixel art illustration for ${sanitizeImageAltText(input.title)}`.slice(0, 180);

      if (config.imageProvider === "mock") {
        const grid = buildMockPixelArtGrid(`${input.title} ${input.description} ${input.styleHint ?? ""}`);
        const pngBytes = encodePixelArtPng(grid, { targetSize });
        return validateGeneratedImageBytes(pngBytes, grid.altText);
      }

      if (isAvatar && config.imageProvider !== "pixel-grid") throw new Error("Avatar generation requires pixel-grid");
      if (isAvatar && config.avatarApiKey !== undefined) {
        const theme = avatarTheme(input.styleHint);
        if (!config.avatarApiKey || !theme || !config.requirePro || config.generalAvailability ||
            config.allowPrivateProjects || config.zeroTrainingTerms) throw new Error("Avatar generation unavailable");
        const { renderRetroAvatar } = await import("./retro-render.ts");
        const prompt = [
          "Draw ONE retro game pixel art profile icon. Large, clean silhouette, centered in a circular safe area.",
          "Simple hand-placed pixel clusters, strong contrast, dark outline, flat colors. No text, grid, swatches, border, gradients or watermark.",
          "Single subject fills the central 78% of a square. Solid background " + theme.colors[0] + ".",
          "Palette " + theme.name + " " + theme.colors.join(", "),
          "Subject " + input.title,
          input.description ? "Optional visual inspiration " + input.description : "",
        ].join("\n");
        const reply = await fetchJsonWithTimeout("https://openrouter.ai/api/v1/images", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + config.avatarApiKey },
          body: JSON.stringify({
            model: AVATAR_MODEL, prompt, resolution: "768", aspect_ratio: "1:1", n: 1,
            output_format: "png", response_format: "b64_json",
            provider: { only: ["black-forest-labs"], allow_fallbacks: false, max_price: { image: 0.008 } },
          }),
        }, config.timeoutMs, fetchImpl, 6 * 1024 * 1024);
        if (!Array.isArray(reply.data) || reply.data.length !== 1) throw new Error("Invalid generated avatar");
        const image = decodeImage(reply.data[0]?.b64_json);
        const bytes = await renderRetroAvatar(Buffer.from(image), theme.name);
        return validateGeneratedImageBytes(bytes, "Retro pixel art avatar");
      }
      if (config.imageProvider === "pixel-grid") {
        const requestedPalette = resolveRequestedPalette(input.styleHint);
        const rawText = await invokeTextModel({
          avatarScene: isAvatar,
          systemPrompt: isAvatar ? AVATAR_SCENE_PROMPT : PROJECT_PIXEL_GRID_SYSTEM_PROMPT,
          userPrompt: buildPixelArtPrompt(input),
          config,
          fetchImpl,
        });
        const parsed = extractJsonObjectFromText(rawText);
        const grid = isAvatar ? renderAvatarScene(parsed, requestedPalette ?? RETRO_AVATAR_PALETTES[0]!) : parsed;
        const validated = validatePixelArtGridSpec(grid, {
          fallbackAltText: fallbackAlt,
          allowedPaletteColors: requestedPalette ? getPaletteHexSet(requestedPalette) : undefined,
        });
        if (!validated.ok) {
          throw new Error(validated.error);
        }
        const pngBytes = encodePixelArtPng(validated.spec, { targetSize });
        return validateGeneratedImageBytes(pngBytes, validated.spec.altText);
      }

      const apiKey = config.imageApiKey;
      if (!apiKey) {
        throw new Error("AI image provider API key is missing.");
      }
      const prompt = buildPixelArtPrompt(input);

      if (config.imageProvider === "openai" || config.imageProvider === "openai-compatible") {
        const base =
          config.imageProvider === "openai"
            ? (config.imageBaseUrl ?? "https://api.openai.com/v1")
            : config.imageBaseUrl!;
        const data = await fetchJsonWithTimeout(
          `${base}/images/generations`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify({
              model: config.imageModel,
              prompt,
              size: "1024x1024",
              n: 1,
            }),
          },
          config.timeoutMs,
          fetchImpl,
          4 * Math.ceil(MAX_PROJECT_IMAGE_BYTES / 3) + 128 * 1024,
        );
        const items = data.data as Array<{ b64_json?: string; revised_prompt?: string }> | undefined;
        const b64 = items?.[0]?.b64_json;
        if (!b64) {
          throw new Error("Image provider did not return base64 image data.");
        }
        const bytes = decodeImage(b64);
        return validateGeneratedImageBytes(bytes, fallbackAlt);
      }

      if (config.imageProvider === "azure-openai") {
        const base = config.imageBaseUrl!;
        const url = `${base}/openai/deployments/${encodeURIComponent(config.imageModel)}/images/generations?api-version=${encodeURIComponent(config.azureApiVersion)}`;
        const data = await fetchJsonWithTimeout(
          url,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "api-key": apiKey,
            },
            body: JSON.stringify({
              prompt,
              size: "1024x1024",
              n: 1,
              response_format: "b64_json",
            }),
          },
          config.timeoutMs,
          fetchImpl,
          4 * Math.ceil(MAX_PROJECT_IMAGE_BYTES / 3) + 128 * 1024,
        );
        const items = data.data as Array<{ b64_json?: string }> | undefined;
        const b64 = items?.[0]?.b64_json;
        if (!b64) {
          throw new Error("Azure OpenAI image endpoint did not return base64 image data.");
        }
        const bytes = decodeImage(b64);
        return validateGeneratedImageBytes(bytes, fallbackAlt);
      }

      if (config.imageProvider === "gemini") {
        const base = config.imageBaseUrl ?? "https://generativelanguage.googleapis.com/v1beta";
        const url = `${base}/models/${encodeURIComponent(config.imageModel)}:generateContent`;
        const data = await fetchJsonWithTimeout(
          url,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": apiKey,
            },
            body: JSON.stringify({
              contents: [{ role: "user", parts: [{ text: prompt }] }],
              generationConfig: {
                candidateCount: 1,
                maxOutputTokens: 2048,
                responseModalities: ["IMAGE"],
              },
            }),
          },
          config.timeoutMs,
          fetchImpl,
          4 * Math.ceil(MAX_PROJECT_IMAGE_BYTES / 3) + 128 * 1024,
        );
        const candidates = data.candidates as
          | Array<{ content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> } }>
          | undefined;
        const inlineData = candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
        if (!inlineData?.data) {
          throw new Error("Gemini image endpoint did not return inline image data.");
        }
        const bytes = decodeImage(inlineData.data);
        return validateGeneratedImageBytes(bytes, fallbackAlt);
      }

      throw new Error(`Unsupported AI image provider: ${String(config.imageProvider)}`);
    },
  };
}
