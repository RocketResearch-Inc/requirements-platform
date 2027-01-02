/**
 * Pure domain service for opt-in AI spec expansion and 8-bit pixel-art generation.
 *
 * Enforces:
 * - Authenticated, admitted user accounts only.
 * - Explicit deployment opt-in flags (`AI_SPEC_ASSIST_ENABLED`, `AI_PIXEL_ART_ENABLED`).
 * - Private project protection: rejects `visibility === "PRIVATE"` unless the
 *   deployment explicitly opts into `AI_ALLOW_PRIVATE_PROJECTS=true`.
 * - Bounded prompt sizes and validated outputs.
 */

import { isSafeAvatarPngDataUrl } from "../profile-service.ts";
import type { PlatformConfig } from "../config.ts";
import { isAdmittedAccount, isProMemberActive, type EntitlementUser, type ProjectVisibility } from "../entitlements.ts";
import type { RequirementDraftInput } from "../validation.ts";
import { avatarContextPolicy, type AiAssistConfig } from "./config.ts";
import { avatarTheme } from "./retro-themes.ts";
import { parseAvatarContext } from "./avatar-context.ts";
import {
  AVATAR_MODEL,
  createAiProviderAdapter,
  type AiProviderAdapter,
  type ExpandedSpecDraft,
  type SpecExpansionInput,
} from "./providers.ts";

export interface AiQuotaSnapshot {
  remaining: number;
  limit: number;
  windowDays: number;
  resetAt?: string;
}

export interface AiDiagnosticEvent {
  event: "ai.generation";
  action: "expand-spec" | "pixel-art";
  mode?: "project" | "avatar";
  provider: string;
  model: string;
  statusCode: number;
  outcome: "ok" | "quota_denied" | "validation_failed" | "provider_error" | "refund_failed";
  latencyMs: number;
  errorCode?: string;
  quotaRemaining?: number;
  quotaLimit?: number;
  refunded?: boolean;
}

function classifyAiErrorCode(err: unknown): string {
  const msg = err instanceof Error ? err.message : "";
  if (/HTTP (\d{3})/.test(msg)) return `provider_http_${msg.match(/HTTP (\d{3})/)![1]}`;
  if (/timeout|abort/i.test(msg)) return "provider_timeout";
  if (msg === "Malformed pixel art grid: invalid avatar scene.") return "invalid_avatar_scene";
  if (msg === "Malformed pixel art grid: invalid avatar layer.") return "invalid_avatar_layer";
  if (/Malformed pixel art grid/i.test(msg)) return "invalid_pixel_grid";
  if (/blank|insufficient visual detail/i.test(msg)) return "blank_pixel_grid";
  if (/does not match the selected palette/i.test(msg)) return "palette_mismatch";
  if (/Invalid AI response|JSON/i.test(msg)) return "invalid_json";
  if (/Incomplete AI proposal|Empty AI proposal|Unknown priority/i.test(msg)) return "invalid_spec_payload";
  if (/Invalid generated avatar/i.test(msg)) return "invalid_avatar_png";
  if (/Invalid image encoding/i.test(msg)) return "invalid_image_encoding";
  return "generation_error";
}

function emitAiDiagnostic(entry: AiDiagnosticEvent) {
  // Structured non-PII diagnostic log: never includes prompts, titles, profile text, emails, or image bytes.
  const line = JSON.stringify(entry);
  if (entry.outcome === "ok") {
    console.info(line);
  } else {
    console.warn(line);
  }
}

export type ConsumeAiQuota = () => Promise<
  | { ok: true; quota: AiQuotaSnapshot; release?: () => Promise<void> }
  | { ok: false; statusCode: 429 | 503; error: string; quota?: AiQuotaSnapshot }
>;

export type ExpandSpecServiceOutcome =
  | { ok: true; statusCode: 200; draft: ExpandedSpecDraft; quota?: AiQuotaSnapshot }
  | {
      ok: false;
      statusCode: 400 | 401 | 403 | 429 | 502 | 503;
      error: string;
      upgradeRequired?: boolean;
      quota?: AiQuotaSnapshot;
    };

export type PixelArtServiceOutcome =
  | {
      ok: true;
      statusCode: 200;
      image: {
        dataUrl: string;
        mimeType: string;
        byteSize: number;
        filename: string;
        altText: string;
      };
      quota?: AiQuotaSnapshot;
    }
  | {
      ok: false;
      statusCode: 400 | 401 | 403 | 429 | 502 | 503;
      error: string;
      upgradeRequired?: boolean;
      quota?: AiQuotaSnapshot;
    };

function parseVisibility(raw: unknown): ProjectVisibility | null {
  return raw === "PUBLIC" || raw === "PRIVATE" ? raw : null;
}

function parseOptionalString(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\0/g, "").trim().slice(0, maxLen);
}

function parseOptionalTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function parseOptionalRequirements(raw: unknown): RequirementDraftInput[] {
  if (!Array.isArray(raw)) return [];
  const list: RequirementDraftInput[] = [];
  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = parseOptionalString(rec.title, 300);
    if (title.length < 3) continue;
    const priority =
      typeof rec.priority === "string" && rec.priority.trim().toUpperCase() === "NICE_TO_HAVE"
        ? "NICE_TO_HAVE"
        : "MUST_HAVE";
    list.push({ title, priority });
  }
  return list;
}

export async function expandProjectSpecDraft(params: {
  user: EntitlementUser | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  aiConfig: AiAssistConfig;
  adapter?: AiProviderAdapter;
  consumeQuota?: ConsumeAiQuota;
}): Promise<ExpandSpecServiceOutcome> {
  const { user, rawBody, config, aiConfig, adapter = createAiProviderAdapter(), consumeQuota } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to use the AI spec assistant." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to use AI assist." };
  }
  if (!aiConfig.specAssistEnabled) {
    return { ok: false, statusCode: 503, error: "AI spec expansion is not enabled on this deployment." };
  }
  if (aiConfig.requirePro && !isProMemberActive(user)) {
    return {
      ok: false,
      statusCode: 403,
      upgradeRequired: true,
      error: `Pro Membership (${config.proAnnualPriceLabel}) is required to use the AI Spec Assistant. Upgrade in Account Settings.`,
    };
  }
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, statusCode: 400, error: "Request body must be a JSON object." };
  }

  const body = rawBody as Record<string, unknown>;
  const visibility = parseVisibility(body.visibility);
  if (!visibility) return { ok: false, statusCode: 400, error: "Choose PUBLIC or PRIVATE visibility." };
  if (visibility === "PRIVATE" && !aiConfig.allowPrivateProjects) {
    return {
      ok: false,
      statusCode: 403,
      error: "AI assist is disabled for private projects on this deployment to protect private specs.",
    };
  }

  if ((typeof body.prompt === "string" && body.prompt.length > 2500) ||
      (typeof body.title === "string" && body.title.length > 140) ||
      (body.tags !== undefined && (!Array.isArray(body.tags) || body.tags.length > 8 ||
        body.tags.some(t => typeof t !== "string" || t.length > 32)))) {
    return { ok: false, statusCode: 400, error: "Shorten the prompt, title or tags before expanding." };
  }
  if ((typeof body.description === "string" && body.description.length > 2500) ||
      (typeof body.deliverable === "string" && body.deliverable.length > 400) ||
      (Array.isArray(body.requirements) && body.requirements.length > 50)) {
    return { ok: false, statusCode: 400, error: "Expand a shorter draft (2,500 context characters, 400 deliverable characters and 50 items max)." };
  }
  if (body.requirements !== undefined && (!Array.isArray(body.requirements) || body.requirements.some(r =>
    typeof r?.title !== "string" || r.title.trim().length < 3 || r.title.length > 300 ||
    !["MUST_HAVE", "NICE_TO_HAVE"].includes(r.priority)))) {
    return { ok: false, statusCode: 400, error: "Check requirement titles (3–300 characters) and priorities." };
  }
  const prompt = parseOptionalString(body.prompt, 2500);
  const currentTitle = parseOptionalString(body.title, 140);
  const currentDescription = parseOptionalString(body.description, 2500);
  const currentDeliverable = parseOptionalString(body.deliverable, 400);
  const currentTags = parseOptionalTags(body.tags);
  const currentRequirements = parseOptionalRequirements(body.requirements);

  if (currentRequirements.length === 50 && currentTitle && currentDescription && currentDeliverable && currentTags.length) {
    return { ok: false, statusCode: 400, error: "This draft has no empty fields or room for additional requirements." };
  }
  const hasEnoughContext =
    prompt.length >= 6 ||
    currentTitle.length >= 4 ||
    currentDescription.length >= 10 ||
    currentRequirements.length > 0;

  if (!hasEnoughContext) {
    return {
      ok: false,
      statusCode: 400,
      error: "Enter a short description, title, or bulleted requirements (at least 6 characters) to expand.",
    };
  }

  let quota: AiQuotaSnapshot | undefined;
  let release: (() => Promise<void>) | undefined;
  const startedAt = Date.now();
  const providerName = aiConfig.specProvider ?? "none";
  if (consumeQuota) {
    const quotaRes = await consumeQuota();
    if (!quotaRes.ok) {
      emitAiDiagnostic({
        event: "ai.generation",
        action: "expand-spec",
        provider: providerName,
        model: aiConfig.specModel,
        statusCode: quotaRes.statusCode,
        outcome: "quota_denied",
        latencyMs: Date.now() - startedAt,
        quotaRemaining: quotaRes.quota?.remaining,
        quotaLimit: quotaRes.quota?.limit,
      });
      return {
        ok: false,
        statusCode: quotaRes.statusCode,
        error: quotaRes.error,
        quota: quotaRes.quota,
      };
    }
    quota = quotaRes.quota;
    release = quotaRes.release;
  }

  const specInput: SpecExpansionInput = {
    prompt,
    currentTitle: currentTitle || undefined,
    currentDescription: currentDescription || undefined,
    currentDeliverable: currentDeliverable || undefined,
    currentTags,
    currentRequirements,
  };

  try {
    const draft = await adapter.expandSpec(specInput, aiConfig);
    emitAiDiagnostic({
      event: "ai.generation",
      action: "expand-spec",
      provider: providerName,
      model: aiConfig.specModel,
      statusCode: 200,
      outcome: "ok",
      latencyMs: Date.now() - startedAt,
      quotaRemaining: quota?.remaining,
      quotaLimit: quota?.limit,
      refunded: false,
    });
    return { ok: true, statusCode: 200, draft, quota };
  } catch (err) {
    const errorCode = classifyAiErrorCode(err);
    try {
      await release?.();
    } catch {
      emitAiDiagnostic({
        event: "ai.generation",
        action: "expand-spec",
        provider: providerName,
        model: aiConfig.specModel,
        statusCode: 503,
        outcome: "refund_failed",
        latencyMs: Date.now() - startedAt,
        errorCode,
        refunded: false,
      });
      return { ok: false, statusCode: 503, error: "Generation failed and the allowance could not be restored. Contact support." };
    }
    emitAiDiagnostic({
      event: "ai.generation",
      action: "expand-spec",
      provider: providerName,
      model: aiConfig.specModel,
      statusCode: 502,
      outcome: errorCode.startsWith("invalid_") ? "validation_failed" : "provider_error",
      latencyMs: Date.now() - startedAt,
      errorCode,
      quotaRemaining: quota ? Math.min(quota.limit, quota.remaining + 1) : undefined,
      quotaLimit: quota?.limit,
      refunded: Boolean(release),
    });
    return {
      ok: false,
      statusCode: 502,
      error:
        "AI spec assistant could not expand your draft right now. Please try again or edit manually." +
        (release ? " Your monthly allowance was not charged." : ""),
    };
  }
}

export async function generateProjectPixelArt(params: {
  user: EntitlementUser | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  aiConfig: AiAssistConfig;
  adapter?: AiProviderAdapter;
  consumeQuota?: ConsumeAiQuota;
}): Promise<PixelArtServiceOutcome> {
  const { user, rawBody, config, aiConfig, adapter = createAiProviderAdapter(), consumeQuota } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to generate 8-bit project art." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to use AI art generation." };
  }
  if (!aiConfig.pixelArtEnabled) {
    return { ok: false, statusCode: 503, error: "AI 8-bit art generation is not enabled on this deployment." };
  }
  const rawMode = rawBody && typeof rawBody === "object" ? (rawBody as Record<string, unknown>).mode : undefined;
  const mode: "project" | "avatar" = rawMode === "avatar" ? "avatar" : "project";
  if (mode === "avatar" && aiConfig.imageProvider !== "pixel-grid" && aiConfig.imageProvider !== "mock") {
    return { ok: false, statusCode: 503, error: "AI avatars require a pixel-grid provider." };
  }
  if (mode === "project" && !config.imageUploadsEnabled) {
    return { ok: false, statusCode: 503, error: "Project image attachments are disabled on this deployment." };
  }
  if (aiConfig.requirePro && !isProMemberActive(user)) {
    return {
      ok: false,
      statusCode: 403,
      upgradeRequired: true,
      error: `Pro Membership (${config.proAnnualPriceLabel}) is required to generate 8-bit project art. Upgrade in Account Settings.`,
    };
  }
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, statusCode: 400, error: "Request body must be a JSON object." };
  }

  const body = rawBody as Record<string, unknown>;
  const visibility = parseVisibility(body.visibility);
  if (!visibility) return { ok: false, statusCode: 400, error: "Choose PUBLIC or PRIVATE visibility." };
  if (visibility === "PRIVATE" && !aiConfig.allowPrivateProjects) {
    return {
      ok: false,
      statusCode: 403,
      error: "AI art generation is disabled for private projects on this deployment to protect private specs.",
    };
  }

  const title = parseOptionalString(body.title, 140);
  const description = parseOptionalString(body.description, 1200);
  const styleHint = parseOptionalString(body.styleHint, 160);

  const nativeAvatar = mode === "avatar" && aiConfig.avatarApiKey !== undefined;
  if (nativeAvatar && (!aiConfig.avatarApiKey || !config.aiAvatarEnabled || !isProMemberActive(user))) {
    return { ok: false, statusCode: 403, error: "Avatar generation is unavailable." };
  }
  if (mode === "avatar" && ((nativeAvatar && (!avatarTheme(styleHint) || !body.avatarRevision)) ||
      (body.avatarRevision !== undefined && body.avatarRevision !== avatarContextPolicy(aiConfig)))) {
    return { ok: false, statusCode: 400, error: "Reload the page and select your avatar theme again." };
  }
  let context = "";
  if (body.profileContext !== undefined || body.contextPolicy !== undefined || body.confirmedNonPersonal !== undefined) {
    const policy = avatarContextPolicy(aiConfig);
    const selected = parseAvatarContext(body.profileContext);
    if (mode !== "avatar" || !policy || !selected || body.confirmedNonPersonal !== true ||
        body.contextPolicy !== policy || config.aiAvatarContextPolicy !== policy) {
      return { ok: false, statusCode: 400, error: "Review the selected details and confirm this request again." };
    }
    context = selected;
  }
  if (title.length < 3 && (mode === "avatar" || description.length < 10)) {
    return {
      ok: false,
      statusCode: 400,
      error:
        mode === "avatar"
          ? "Enter a short avatar idea (3+ chars) so we know what 8-bit icon to draw."
          : "Add a project title (3+ chars) or description (10+ chars) so we know what 8-bit art to draw.",
    };
  }

  let quota: AiQuotaSnapshot | undefined;
  let release: (() => Promise<void>) | undefined;
  const startedAt = Date.now();
  const effectiveProvider = nativeAvatar ? "openrouter" :
    aiConfig.imageProvider === "pixel-grid"
      ? `pixel-grid:${aiConfig.specProvider ?? "none"}`
      : (aiConfig.imageProvider ?? "none");
  const effectiveModel = nativeAvatar ? AVATAR_MODEL :
    aiConfig.imageProvider === "pixel-grid" ? aiConfig.specModel : aiConfig.imageModel;

  if (consumeQuota) {
    const quotaRes = await consumeQuota();
    if (!quotaRes.ok) {
      emitAiDiagnostic({
        event: "ai.generation",
        action: "pixel-art",
        mode,
        provider: effectiveProvider,
        model: effectiveModel,
        statusCode: quotaRes.statusCode,
        outcome: "quota_denied",
        latencyMs: Date.now() - startedAt,
        quotaRemaining: quotaRes.quota?.remaining,
        quotaLimit: quotaRes.quota?.limit,
      });
      return {
        ok: false,
        statusCode: quotaRes.statusCode,
        error: quotaRes.error,
        quota: quotaRes.quota,
      };
    }
    quota = quotaRes.quota;
    release = quotaRes.release;
  }

  try {
    const generated = await adapter.generatePixelArt(
      {
        title: title || description.slice(0, 80),
        description: mode === "avatar" ? context : description || title,
        styleHint: styleHint || undefined,
        mode,
      },
      aiConfig,
    );
    const base64 = Buffer.from(generated.bytes).toString("base64");
    if (mode === "avatar" && !isSafeAvatarPngDataUrl(`data:${generated.mimeType};base64,${base64}`)) {
      throw new Error("Invalid generated avatar");
    }
    const slugHint = (title || "project")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32) || "project";

    emitAiDiagnostic({
      event: "ai.generation",
      action: "pixel-art",
      mode,
      provider: effectiveProvider,
      model: effectiveModel,
      statusCode: 200,
      outcome: "ok",
      latencyMs: Date.now() - startedAt,
      quotaRemaining: quota?.remaining,
      quotaLimit: quota?.limit,
      refunded: false,
    });

    return {
      ok: true,
      statusCode: 200,
      image: {
        dataUrl: `data:${generated.mimeType};base64,${base64}`,
        mimeType: generated.mimeType,
        byteSize: generated.bytes.length,
        filename: `${slugHint}-8bit.${generated.ext}`,
        altText: generated.altText,
      },
      quota,
    };
  } catch (err) {
    const errorCode = classifyAiErrorCode(err);
    try {
      await release?.();
    } catch {
      emitAiDiagnostic({
        event: "ai.generation",
        action: "pixel-art",
        mode,
        provider: effectiveProvider,
        model: effectiveModel,
        statusCode: 503,
        outcome: "refund_failed",
        latencyMs: Date.now() - startedAt,
        errorCode,
        refunded: false,
      });
      return { ok: false, statusCode: 503, error: "Generation failed and the allowance could not be restored. Contact support." };
    }
    const unavailable = errorCode === "provider_http_503" || errorCode === "provider_timeout";
    const statusCode = unavailable ? 503 : 502;
    const message = unavailable
      ? "The art service is temporarily unavailable. Please try again in a few minutes."
      : ["invalid_pixel_grid", "invalid_avatar_scene", "invalid_avatar_layer", "blank_pixel_grid", "palette_mismatch", "invalid_avatar_png"].includes(errorCode)
        ? "The generated art failed the image checks. Try generating a new design."
        : "Could not generate 8-bit art right now. Please try again later.";
    emitAiDiagnostic({
      event: "ai.generation",
      action: "pixel-art",
      mode,
      provider: effectiveProvider,
      model: effectiveModel,
      statusCode,
      outcome: errorCode.startsWith("provider_") ? "provider_error" : "validation_failed",
      latencyMs: Date.now() - startedAt,
      errorCode,
      quotaRemaining: quota ? Math.min(quota.limit, quota.remaining + 1) : undefined,
      quotaLimit: quota?.limit,
      refunded: Boolean(release),
    });
    return {
      ok: false,
      statusCode,
      error: message + (release ? " Your monthly credit was restored." : ""),
    };
  }
}
