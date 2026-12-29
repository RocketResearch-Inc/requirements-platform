/**
 * Provider-agnostic, deploy-configurable, strictly opt-in configuration for
 * AI spec expansion and 8-bit pixel-art generation.
 *
 * All features default to OFF unless explicitly enabled via environment variables.
 * Drafts explicitly marked PRIVATE are blocked unless the
 * deployment explicitly sets AI_ALLOW_PRIVATE_PROJECTS=true (intended only for
 * zero-training commercial/cloud-credit endpoints).
 */

export type AiSpecProvider =
  | "openai"
  | "azure-openai"
  | "gemini"
  | "anthropic"
  | "openai-compatible"
  | "mock";

export type AiImageProvider =
  | "openai"
  | "azure-openai"
  | "gemini"
  | "openai-compatible"
  | "pixel-grid"
  | "mock";

export interface AiAssistConfig {
  specAssistEnabled: boolean;
  pixelArtEnabled: boolean;
  allowPrivateProjects: boolean;
  requirePro: boolean;
  generalAvailability: boolean;
  zeroTrainingTerms: boolean;
  specMonthlyLimit: number;
  pixelArtMonthlyLimit: number;
  specProvider: AiSpecProvider | null;
  specModel: string;
  specApiKey: string | null;
  specBaseUrl: string | null;
  imageProvider: AiImageProvider | null;
  // Undefined keeps the original renderer. Null means explicitly configured but unsafe.
  avatarApiKey?: string | null;
  imageModel: string;
  imageApiKey: string | null;
  imageBaseUrl: string | null;
  specDailyAttempts: number;
  artDailyAttempts: number;
  azureApiVersion: string;
  timeoutMs: number;
}

export interface PublicAiAssistCapabilities {
  specAssistEnabled: boolean;
  pixelArtEnabled: boolean;
  allowPrivateProjects: boolean;
  requirePro: boolean;
  specMonthlyLimit: number;
  pixelArtMonthlyLimit: number;
}

const VALID_SPEC_PROVIDERS = new Set<AiSpecProvider>([
  "openai",
  "azure-openai",
  "gemini",
  "anthropic",
  "openai-compatible",
  "mock",
]);

const VALID_IMAGE_PROVIDERS = new Set<AiImageProvider>([
  "openai",
  "azure-openai",
  "gemini",
  "openai-compatible",
  "pixel-grid",
  "mock",
]);

const DEFAULT_SPEC_MODELS: Record<AiSpecProvider, string> = {
  openai: "gpt-4.1-mini",
  "azure-openai": "gpt-4.1-mini",
  gemini: "gemini-3.5-flash-lite",
  anthropic: "claude-sonnet-4-5",
  "openai-compatible": "gpt-4.1-mini",
  mock: "mock-spec-v1",
};

const DEFAULT_IMAGE_MODELS: Record<AiImageProvider, string> = {
  openai: "gpt-image-1",
  "azure-openai": "gpt-image-1",
  gemini: "gemini-3.1-flash-lite-image",
  "openai-compatible": "gpt-image-1",
  "pixel-grid": "pixel-grid-16x16",
  mock: "mock-pixel-art-v1",
};

function parseOptInBoolean(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function parseDefaultTrueBoolean(raw: string | undefined): boolean {
  if (!raw?.trim()) return true;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "false" || normalized === "0" || normalized === "no") return false;
  return true;
}

/**
 * Shared Postgres write-rate-limit counter enforces `BETWEEN 1 AND 60` hits per window.
 * Clamp configurable 30-day per-user AI allowances cleanly within that exact range.
 */
function parseMonthlyQuota(raw: string | undefined, defaultLimit: number): number {
  if (!raw?.trim()) return defaultLimit;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return defaultLimit;
  return Math.max(1, Math.min(60, parsed));
}

function firstNonEmpty(...values: Array<string | undefined>): string | null {
  for (const val of values) {
    const trimmed = val?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

// Native adapters have fixed origins. Only the compatible adapter accepts
// arbitrary explicit endpoints and only with its own feature-specific key.
type Provider = AiSpecProvider | AiImageProvider;
function endpoint(provider: Provider | null, raw: string | null, prod: boolean): string | null {
  if (!raw) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.username || url.password || /[?#\\\s]/.test(raw)) return null;
  if (provider === "azure-openai") {
    if (url.protocol !== "https:" || url.port || url.pathname !== "/" ||
        !/^[a-z0-9-]+\.openai\.azure\.com$/.test(url.hostname)) return null;
    return url.origin;
  }
  if (provider !== "openai-compatible") return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && !prod && url.protocol === "http:")) return null;
  return url.href.replace(/\/+$/, "");
}

function credentials(
  provider: Provider | null,
  kind: "SPEC" | "IMAGE",
  env: Record<string, string | undefined>,
  prod: boolean,
) {
  const specific = firstNonEmpty(env["AI_" + kind + "_BASE_URL"]);
  const legacy = firstNonEmpty(env.AI_BASE_URL);
  const raw = specific ?? legacy ??
    (provider === "azure-openai" ? firstNonEmpty(env.AZURE_OPENAI_ENDPOINT) : null);
  const baseUrl = endpoint(provider, raw, prod);
  const explicit = firstNonEmpty(env["AI_" + kind + "_API_KEY"]);
  const nativeKey = provider === "openai" ? env.OPENAI_API_KEY
    : provider === "azure-openai" && (!specific || specific === env.AZURE_OPENAI_ENDPOINT) ? env.AZURE_OPENAI_API_KEY
    : provider === "gemini" ? env.GEMINI_API_KEY
    : provider === "anthropic" ? env.ANTHROPIC_API_KEY : undefined;
  const needsEndpoint = provider === "openai-compatible" || provider === "azure-openai";
  const compatible = provider !== "openai-compatible" || Boolean(specific && explicit);
  const valid = !legacy && compatible && (needsEndpoint ? !!baseUrl : !raw);
  const apiKey = valid ? firstNonEmpty(explicit ?? undefined, nativeKey) : null;
  return { baseUrl, apiKey, ready: valid && (provider === "mock" ? !prod : Boolean(provider && apiKey)) };
}

function attemptCap(raw: string | undefined, fallback: number) {
  if (raw === undefined) return fallback;
  return /^(?:[1-9]|[1-5]\d|60)$/.test(raw.trim()) ? Number(raw) : 0;
}

function parseTimeoutMs(raw: string | undefined): number {
  if (!raw?.trim()) return 25_000;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return 25_000;
  return Math.max(5_000, Math.min(45_000, parsed));
}

function parseSpecProvider(raw: string | undefined): AiSpecProvider | null {
  const normalized = raw?.trim().toLowerCase() as AiSpecProvider | undefined;
  if (!normalized || !VALID_SPEC_PROVIDERS.has(normalized)) return null;
  return normalized;
}

function parseImageProvider(raw: string | undefined): AiImageProvider | null {
  const normalized = raw?.trim().toLowerCase() as AiImageProvider | undefined;
  if (!normalized || !VALID_IMAGE_PROVIDERS.has(normalized)) return null;
  return normalized;
}

export function loadAiAssistConfig(
  env: Record<string, string | undefined> = process.env,
  options?: { allowReadOnlyPreview?: boolean },
): AiAssistConfig {
  const isProd = env.NODE_ENV === "production";
  const allowReadOnlyPreview = options?.allowReadOnlyPreview ?? parseOptInBoolean(env.ALLOW_READ_ONLY_PREVIEW);

  const requestedSpec = !allowReadOnlyPreview && parseOptInBoolean(env.AI_SPEC_ASSIST_ENABLED);
  const requestedImage = !allowReadOnlyPreview && parseOptInBoolean(env.AI_PIXEL_ART_ENABLED);
  const hostedRender = env.RENDER === "true" && env.PLATFORM_MODE === "hosted";
  const generalAvailability = env.AI_PILOT_EMAIL === undefined && parseOptInBoolean(env.AI_GENERAL_AVAILABILITY);
  const pilot = env.AI_PILOT_EMAIL !== undefined || (hostedRender && !generalAvailability);
  const allowPrivateProjects = !pilot && !allowReadOnlyPreview && parseOptInBoolean(env.AI_ALLOW_PRIVATE_PROJECTS);
  const requirePro = pilot || parseDefaultTrueBoolean(env.AI_REQUIRE_PRO);
  const zeroTrainingTerms = parseOptInBoolean(env.AI_ZERO_TRAINING_TERMS);
  const specMonthlyLimit = parseMonthlyQuota(env.AI_SPEC_MONTHLY_LIMIT, 12);
  const pixelArtMonthlyLimit = parseMonthlyQuota(env.AI_PIXEL_ART_MONTHLY_LIMIT, 2);

  const specProvider = parseSpecProvider(env.AI_SPEC_PROVIDER ?? env.AI_PROVIDER);
  const spec = credentials(specProvider, "SPEC", env, isProd);
  const specModel = firstNonEmpty(env.AI_SPEC_MODEL) ?? (specProvider ? DEFAULT_SPEC_MODELS[specProvider] : "");
  // Omission alone allows the text-only grid default. A typo never switches processors.
  const implicitGrid = env.AI_IMAGE_PROVIDER === undefined && requestedImage && spec.ready &&
    !firstNonEmpty(env.AI_IMAGE_BASE_URL, env.AI_IMAGE_API_KEY, env.AI_IMAGE_MODEL);
  const imageProvider = implicitGrid ? (specProvider === "mock" ? "mock" : "pixel-grid") : parseImageProvider(env.AI_IMAGE_PROVIDER);
  const image = credentials(imageProvider, "IMAGE", env, isProd);
  const imageModel = firstNonEmpty(env.AI_IMAGE_MODEL) ?? (imageProvider ? DEFAULT_IMAGE_MODELS[imageProvider] : "");
  const gridReady = spec.ready && specProvider !== "mock" && !firstNonEmpty(env.AI_IMAGE_BASE_URL, env.AI_IMAGE_API_KEY, env.AI_IMAGE_MODEL);
  const specDailyAttempts = attemptCap(env.AI_SPEC_DAILY_ATTEMPTS, 24);
  const artDailyAttempts = attemptCap(env.AI_ART_DAILY_ATTEMPTS, 6);
  return {
    specDailyAttempts,
    artDailyAttempts,
    specAssistEnabled: requestedSpec && spec.ready && specDailyAttempts > 0,
    pixelArtEnabled: requestedImage && artDailyAttempts > 0 && (imageProvider === "pixel-grid" ? gridReady : image.ready),
    allowPrivateProjects,
    requirePro,
    generalAvailability,
    zeroTrainingTerms,
    specMonthlyLimit,
    pixelArtMonthlyLimit,
    specProvider,
    specModel,
    specApiKey: spec.apiKey,
    specBaseUrl: spec.baseUrl,
    imageProvider,
    avatarApiKey: env.AI_AVATAR_API_KEY === undefined ? undefined :
      imageProvider === "pixel-grid" && !zeroTrainingTerms && !allowReadOnlyPreview &&
      /^[^\s,;@]+@[^\s,;@]+\.[^\s,;@]+$/.test(env.AI_PILOT_EMAIL?.trim() ?? "")
        ? firstNonEmpty(env.AI_AVATAR_API_KEY) : null,
    imageModel,
    imageApiKey: image.apiKey,
    imageBaseUrl: image.baseUrl,
    azureApiVersion: firstNonEmpty(env.AI_AZURE_API_VERSION) ?? "2024-10-21",
    timeoutMs: parseTimeoutMs(env.AI_REQUEST_TIMEOUT_MS),
  };
}

export function getPublicAiAssistCapabilities(config: Pick<
  AiAssistConfig,
  "specAssistEnabled" | "pixelArtEnabled" | "allowPrivateProjects" | "requirePro" | "specMonthlyLimit" | "pixelArtMonthlyLimit"
>): PublicAiAssistCapabilities {
  return {
    specAssistEnabled: config.specAssistEnabled,
    pixelArtEnabled: config.pixelArtEnabled,
    allowPrivateProjects: config.allowPrivateProjects,
    requirePro: config.requirePro,
    specMonthlyLimit: config.specMonthlyLimit,
    pixelArtMonthlyLimit: config.pixelArtMonthlyLimit,
  };
}

export function processorName(provider: Provider | null) {
  switch (provider) {
    case "openai": return "OpenAI";
    case "azure-openai": return "Azure OpenAI";
    case "anthropic": return "Anthropic";
    case "gemini": return "Google Gemini Developer API";
    case "openai-compatible": return "the site’s configured third-party AI gateway";
    case "mock": return "the local simulator";
    default: return "the configured AI service";
  }
}

// A non-secret revision for one-request consent. A provider change invalidates
// a stale form, even if both integrations have the same disclosure today.
export function avatarContextPolicy(ai: AiAssistConfig): string | undefined {
  if (!ai.pixelArtEnabled || ai.imageProvider !== "pixel-grid" || !ai.specProvider) return undefined;
  if (ai.avatarApiKey === null) return undefined;
  if (ai.avatarApiKey) return "avatar-v2-nonpersonal-fixed16";
  return `avatar-v1-nonpersonal-${ai.specProvider}`;
}
