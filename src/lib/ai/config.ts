/**
 * Provider-agnostic, deploy-configurable, strictly opt-in configuration for
 * AI spec expansion and 8-bit pixel-art generation.
 *
 * All features default to OFF unless explicitly enabled via environment variables.
 * Private project content is never sent to external AI providers unless the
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
  specMonthlyLimit: number;
  pixelArtMonthlyLimit: number;
  specProvider: AiSpecProvider | null;
  specModel: string;
  specApiKey: string | null;
  specBaseUrl: string | null;
  imageProvider: AiImageProvider | null;
  imageModel: string;
  imageApiKey: string | null;
  imageBaseUrl: string | null;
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
  gemini: "gemini-2.5-flash",
  anthropic: "claude-sonnet-4-5",
  "openai-compatible": "gpt-4.1-mini",
  mock: "mock-spec-v1",
};

const DEFAULT_IMAGE_MODELS: Record<AiImageProvider, string> = {
  openai: "gpt-image-1",
  "azure-openai": "gpt-image-1",
  gemini: "gemini-2.5-flash-image",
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

function validateProviderBaseUrl(raw: string | null, isProd: boolean): string | null {
  if (!raw) return null;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1" || host === "::1";
  if (parsed.protocol === "https:") {
    return raw.replace(/\/+$/, "");
  }
  if (!isProd && parsed.protocol === "http:" && isLoopback) {
    return raw.replace(/\/+$/, "");
  }
  return null;
}

function resolveApiKeyForProvider(
  provider: AiSpecProvider | AiImageProvider | null,
  explicitKey: string | null,
  env: Record<string, string | undefined>,
): string | null {
  if (!provider || provider === "mock") return null;
  if (explicitKey) return explicitKey;

  switch (provider) {
    case "openai":
      return firstNonEmpty(env.AI_API_KEY, env.OPENAI_API_KEY);
    case "azure-openai":
      return firstNonEmpty(env.AI_API_KEY, env.AZURE_OPENAI_API_KEY);
    case "gemini":
      return firstNonEmpty(env.AI_API_KEY, env.GEMINI_API_KEY, env.GOOGLE_API_KEY);
    case "anthropic":
      return firstNonEmpty(env.AI_API_KEY, env.ANTHROPIC_API_KEY);
    case "openai-compatible":
      return firstNonEmpty(env.AI_API_KEY, env.OPENAI_API_KEY);
    case "pixel-grid":
      return firstNonEmpty(env.AI_SPEC_API_KEY, env.AI_API_KEY);
  }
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

function isSpecProviderConfigured(params: {
  provider: AiSpecProvider | null;
  apiKey: string | null;
  baseUrl: string | null;
  isProd: boolean;
}): boolean {
  const { provider, apiKey, baseUrl, isProd } = params;
  if (!provider) return false;
  if (provider === "mock") return !isProd;
  if (!apiKey) return false;
  if ((provider === "azure-openai" || provider === "openai-compatible") && !baseUrl) {
    return false;
  }
  return true;
}

function isImageProviderConfigured(params: {
  provider: AiImageProvider | null;
  apiKey: string | null;
  baseUrl: string | null;
  specReady: boolean;
  isProd: boolean;
}): boolean {
  const { provider, apiKey, baseUrl, specReady, isProd } = params;
  if (!provider) return false;
  if (provider === "mock") return !isProd;
  if (provider === "pixel-grid") return specReady;
  if (!apiKey) return false;
  if ((provider === "azure-openai" || provider === "openai-compatible") && !baseUrl) {
    return false;
  }
  return true;
}

export function loadAiAssistConfig(
  env: Record<string, string | undefined> = process.env,
  options?: { allowReadOnlyPreview?: boolean },
): AiAssistConfig {
  const isProd = env.NODE_ENV === "production";
  const allowReadOnlyPreview = options?.allowReadOnlyPreview ?? parseOptInBoolean(env.ALLOW_READ_ONLY_PREVIEW);

  const requestedSpec = !allowReadOnlyPreview && parseOptInBoolean(env.AI_SPEC_ASSIST_ENABLED);
  const requestedImage = !allowReadOnlyPreview && parseOptInBoolean(env.AI_PIXEL_ART_ENABLED);
  const allowPrivateProjects = !allowReadOnlyPreview && parseOptInBoolean(env.AI_ALLOW_PRIVATE_PROJECTS);
  const requirePro = parseDefaultTrueBoolean(env.AI_REQUIRE_PRO);
  const specMonthlyLimit = parseMonthlyQuota(env.AI_SPEC_MONTHLY_LIMIT, 12);
  const pixelArtMonthlyLimit = parseMonthlyQuota(env.AI_PIXEL_ART_MONTHLY_LIMIT, 2);

  const specProvider = parseSpecProvider(env.AI_SPEC_PROVIDER ?? env.AI_PROVIDER);
  const rawSpecBaseUrl = firstNonEmpty(env.AI_SPEC_BASE_URL, env.AI_BASE_URL, env.AZURE_OPENAI_ENDPOINT);
  const specBaseUrl = validateProviderBaseUrl(rawSpecBaseUrl, isProd);
  const specApiKey = resolveApiKeyForProvider(specProvider, firstNonEmpty(env.AI_SPEC_API_KEY), env);
  const specModel =
    firstNonEmpty(env.AI_SPEC_MODEL) ?? (specProvider ? DEFAULT_SPEC_MODELS[specProvider] : "");

  const specConfigured = isSpecProviderConfigured({
    provider: specProvider,
    apiKey: specApiKey,
    baseUrl: specBaseUrl,
    isProd,
  });

  const explicitImageProvider = parseImageProvider(env.AI_IMAGE_PROVIDER);
  // If pixel art is opted in without an explicit image provider, fall back to
  // `pixel-grid` when a text spec provider is configured so Claude/text-only credits still work.
  const imageProvider: AiImageProvider | null =
    explicitImageProvider ??
    (requestedImage && specConfigured ? "pixel-grid" : null);

  const rawImageBaseUrl = firstNonEmpty(env.AI_IMAGE_BASE_URL, env.AI_BASE_URL, env.AZURE_OPENAI_ENDPOINT);
  const imageBaseUrl = validateProviderBaseUrl(rawImageBaseUrl, isProd);
  const imageApiKey = resolveApiKeyForProvider(imageProvider, firstNonEmpty(env.AI_IMAGE_API_KEY), env);
  const imageModel =
    firstNonEmpty(env.AI_IMAGE_MODEL) ?? (imageProvider ? DEFAULT_IMAGE_MODELS[imageProvider] : "");

  const imageConfigured = isImageProviderConfigured({
    provider: imageProvider,
    apiKey: imageApiKey,
    baseUrl: imageBaseUrl,
    specReady: specConfigured,
    isProd,
  });

  return {
    specAssistEnabled: requestedSpec && specConfigured,
    pixelArtEnabled: requestedImage && imageConfigured,
    allowPrivateProjects,
    requirePro,
    specMonthlyLimit,
    pixelArtMonthlyLimit,
    specProvider,
    specModel,
    specApiKey,
    specBaseUrl,
    imageProvider,
    imageModel,
    imageApiKey,
    imageBaseUrl,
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
