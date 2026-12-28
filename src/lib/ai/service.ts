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

import type { PlatformConfig } from "../config.ts";
import { isAdmittedAccount, isProMemberActive, type EntitlementUser, type ProjectVisibility } from "../entitlements.ts";
import type { RequirementDraftInput } from "../validation.ts";
import type { AiAssistConfig } from "./config.ts";
import {
  createAiProviderAdapter,
  type AiProviderAdapter,
  type ExpandedSpecDraft,
  type SpecExpansionInput,
} from "./providers.ts";

export interface AiQuotaSnapshot {
  remaining: number;
  limit: number;
  windowDays: number;
}

export type ConsumeAiQuota = () => Promise<
  | { ok: true; quota: AiQuotaSnapshot }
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

function parseVisibility(raw: unknown): ProjectVisibility {
  return typeof raw === "string" && raw.trim().toUpperCase() === "PRIVATE" ? "PRIVATE" : "PUBLIC";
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
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = parseOptionalString(rec.title, 240);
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
  if (visibility === "PRIVATE" && !aiConfig.allowPrivateProjects) {
    return {
      ok: false,
      statusCode: 403,
      error: "AI assist is disabled for private projects on this deployment to protect private specs.",
    };
  }

  const prompt = parseOptionalString(body.prompt, 2500);
  const currentTitle = parseOptionalString(body.title, 140);
  const currentDescription = parseOptionalString(body.description, 2500);
  const currentDeliverable = parseOptionalString(body.deliverable, 400);
  const currentTags = parseOptionalTags(body.tags);
  const currentRequirements = parseOptionalRequirements(body.requirements);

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
  if (consumeQuota) {
    const quotaRes = await consumeQuota();
    if (!quotaRes.ok) {
      return {
        ok: false,
        statusCode: quotaRes.statusCode,
        error: quotaRes.error,
        quota: quotaRes.quota,
      };
    }
    quota = quotaRes.quota;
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
    return { ok: true, statusCode: 200, draft, quota };
  } catch {
    return {
      ok: false,
      statusCode: 502,
      error: "AI spec assistant could not expand your draft right now. Please try again or edit manually.",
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
  if (!config.imageUploadsEnabled) {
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

  if (title.length < 3 && description.length < 10) {
    return {
      ok: false,
      statusCode: 400,
      error: "Add a project title (3+ chars) or description (10+ chars) so we know what 8-bit art to draw.",
    };
  }

  let quota: AiQuotaSnapshot | undefined;
  if (consumeQuota) {
    const quotaRes = await consumeQuota();
    if (!quotaRes.ok) {
      return {
        ok: false,
        statusCode: quotaRes.statusCode,
        error: quotaRes.error,
        quota: quotaRes.quota,
      };
    }
    quota = quotaRes.quota;
  }

  try {
    const generated = await adapter.generatePixelArt(
      {
        title: title || description.slice(0, 80),
        description: description || title,
        styleHint: styleHint || undefined,
      },
      aiConfig,
    );
    const base64 = Buffer.from(generated.bytes).toString("base64");
    const slugHint = (title || "project")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 32) || "project";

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
  } catch {
    return {
      ok: false,
      statusCode: 502,
      error: "Could not generate 8-bit art right now. Please try again or upload an image manually.",
    };
  }
}
