/**
 * Provider-agnostic, deploy-configurable, strictly opt-in configuration for
 * external existing-solution discovery (`gemini-grounding` | `exa` | `tavily`
 * | `brave` | `serper` | `mock`).
 *
 * Defaults completely OFF unless `AI_DISCOVERY_ENABLED=true`.
 * When enabled with `AI_DISCOVERY_PROVIDER=exa`, runs multi-query passage
 * retrieval + 2-pass structured extraction & adversarial claim verification
 * by default (`verifyClaims: true`). Any structured search provider (`tavily`,
 * `brave`, `serper`) can also enable the 2-pass verifier via
 * `AI_DISCOVERY_VERIFY_CLAIMS=true`.
 */

import {
  loadAiAssistConfig,
  processorName,
  type AiAssistConfig,
} from "./config.ts";

export type AiDiscoveryProvider =
  | "gemini-grounding"
  | "exa"
  | "tavily"
  | "brave"
  | "serper"
  | "mock";

export type GeminiThinkingLevel = "minimal" | "low" | "medium" | "high";

export interface AiDiscoveryConfig {
  enabled: boolean;
  provider: AiDiscoveryProvider | null;
  apiKey: string | null;
  model: string;
  verifierModel: string | null;
  verifierThinkingLevel: GeminiThinkingLevel | null;
  verifierThinkingBudget: number | null;
  requirePro: boolean;
  allowPrivateProjects: boolean;
  monthlyLimit: number;
  dailyAttempts: number;
  timeoutMs: number;
  transientOnly: boolean;
  verifyClaims: boolean;
}

const VALID_DISCOVERY_PROVIDERS = new Set<AiDiscoveryProvider>([
  "gemini-grounding",
  "exa",
  "tavily",
  "brave",
  "serper",
  "mock",
]);

function parseOptInBoolean(raw: string | undefined): boolean {
  if (!raw) return false;
  const n = raw.trim().toLowerCase();
  return n === "true" || n === "1" || n === "yes";
}

function firstNonEmpty(...values: Array<string | undefined>): string | null {
  for (const val of values) {
    const trimmed = val?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

function parseMonthlyQuota(raw: string | undefined, defaultLimit: number): number {
  if (!raw?.trim()) return defaultLimit;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return defaultLimit;
  return Math.max(1, Math.min(60, parsed));
}

function attemptCap(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  return /^(?:[1-9]|[1-5]\d|60)$/.test(raw.trim()) ? Number(raw) : 0;
}

const VALID_THINKING_LEVELS = new Set<GeminiThinkingLevel>([
  "minimal",
  "low",
  "medium",
  "high",
]);

function parseVerifierThinkingLevel(raw: string | undefined): GeminiThinkingLevel | null {
  if (!raw?.trim()) return null;
  const normalized = raw.trim().toLowerCase() as GeminiThinkingLevel;
  return VALID_THINKING_LEVELS.has(normalized) ? normalized : null;
}

function parseVerifierThinkingBudget(raw: string | undefined): number | null {
  if (!raw?.trim()) return null;
  if (!/^\d+$/.test(raw.trim())) return null;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 8192) return null;
  return parsed;
}

function parseProvider(raw: string | undefined): AiDiscoveryProvider | null {
  const normalized = raw?.trim().toLowerCase() as AiDiscoveryProvider | undefined;
  if (!normalized || !VALID_DISCOVERY_PROVIDERS.has(normalized)) return null;
  return normalized;
}

export function loadAiDiscoveryConfig(
  env: Record<string, string | undefined> = process.env,
  options?: { allowReadOnlyPreview?: boolean; aiConfig?: AiAssistConfig },
): AiDiscoveryConfig {
  const hosted = env.PLATFORM_MODE === "hosted";
  const isProd = hosted || env.NODE_ENV === "production";
  const allowReadOnlyPreview =
    options?.allowReadOnlyPreview ?? parseOptInBoolean(env.ALLOW_READ_ONLY_PREVIEW);
  const aiConfig =
    options?.aiConfig ?? loadAiAssistConfig(env, { allowReadOnlyPreview });

  const requested = !allowReadOnlyPreview && parseOptInBoolean(env.AI_DISCOVERY_ENABLED);
  const explicitProvider = env.AI_DISCOVERY_PROVIDER;
  // If AI_DISCOVERY_PROVIDER is omitted and Gemini spec assist is configured, default to gemini-grounding.
  const provider: AiDiscoveryProvider | null =
    explicitProvider !== undefined
      ? parseProvider(explicitProvider)
      : requested && (aiConfig.specProvider === "gemini" || firstNonEmpty(env.GEMINI_API_KEY))
        ? "gemini-grounding"
        : null;

  // Hosted switches must never forward another vendor's fallback credential.
  const genericKey = hosted ? undefined : env.AI_DISCOVERY_API_KEY;
  let apiKey: string | null = null;
  if (provider === "gemini-grounding") {
    apiKey = firstNonEmpty(
      genericKey,
      aiConfig.specProvider === "gemini" ? (aiConfig.specApiKey ?? undefined) : undefined,
      env.GEMINI_API_KEY,
    );
  } else if (provider === "exa") {
    apiKey = firstNonEmpty(env.EXA_API_KEY, genericKey);
  } else if (provider === "tavily") {
    apiKey = firstNonEmpty(env.TAVILY_API_KEY, genericKey);
  } else if (provider === "brave") {
    apiKey = firstNonEmpty(env.BRAVE_SEARCH_API_KEY, genericKey);
  } else if (provider === "serper") {
    apiKey = firstNonEmpty(env.SERPER_API_KEY, genericKey);
  }

  const needsSpecSynthesizer =
    provider === "exa" || provider === "tavily" || provider === "brave" || provider === "serper";
  const specSynthReady = Boolean(
    aiConfig.specProvider &&
      (aiConfig.specProvider === "mock" ? !isProd : Boolean(aiConfig.specApiKey)),
  );

  const credentialsReady =
    provider === "mock"
      ? !isProd
      : provider === "gemini-grounding"
        ? Boolean(apiKey)
        : needsSpecSynthesizer
          ? Boolean(apiKey && specSynthReady)
          : false;

  const dailyAttempts = attemptCap(env.AI_DISCOVERY_DAILY_ATTEMPTS, 12);
  const monthlyLimit = parseMonthlyQuota(env.AI_DISCOVERY_MONTHLY_LIMIT, 8);
  const model =
    (provider === "gemini-grounding" ? firstNonEmpty(env.AI_DISCOVERY_MODEL) : null) ??
    (provider === "gemini-grounding"
      ? (aiConfig.specProvider === "gemini" && aiConfig.specModel
          ? aiConfig.specModel
          : "gemini-3.5-flash-lite")
      : aiConfig.specModel || "mock-discovery-v1");

  const allowPrivateProjects =
    !hosted && provider !== "gemini-grounding" && !allowReadOnlyPreview &&
    aiConfig.allowPrivateProjects &&
    parseOptInBoolean(env.AI_DISCOVERY_ALLOW_PRIVATE_PROJECTS);

  const explicitVerify = env.AI_DISCOVERY_VERIFY_CLAIMS;
  const verifyClaims =
    needsSpecSynthesizer &&
    (provider === "exa" || parseOptInBoolean(explicitVerify));
  const verifierModel = verifyClaims
    ? (firstNonEmpty(env.AI_DISCOVERY_VERIFIER_MODEL) ??
        (aiConfig.specProvider === "gemini" ? "gemini-3.5-flash" : null))
    : null;
  const verifierThinkingLevel = verifyClaims
    ? parseVerifierThinkingLevel(env.AI_DISCOVERY_VERIFIER_THINKING_LEVEL)
    : null;
  const verifierThinkingBudget = verifyClaims
    ? parseVerifierThinkingBudget(env.AI_DISCOVERY_VERIFIER_THINKING_BUDGET)
    : null;

  return {
    enabled: requested && credentialsReady && dailyAttempts > 0,
    provider,
    apiKey,
    model,
    verifierModel,
    verifierThinkingLevel,
    verifierThinkingBudget,
    requirePro: hosted || aiConfig.requirePro,
    allowPrivateProjects,
    monthlyLimit,
    dailyAttempts,
    timeoutMs: aiConfig.timeoutMs,
    // Brave self-serve terms prohibit long-term DB caching of raw search results.
    transientOnly: provider === "brave" || provider === "gemini-grounding",
    verifyClaims,
  };
}

export function discoveryProcessorName(
  provider: AiDiscoveryProvider | null,
  aiConfig?: Pick<AiAssistConfig, "specProvider">,
): string {
  switch (provider) {
    case "gemini-grounding":
      return "Google Gemini Developer API (with Google Search grounding)";
    case "exa":
      return aiConfig?.specProvider
        ? `Exa Search and ${processorName(aiConfig.specProvider)}`
        : "Exa Search";
    case "tavily":
      return aiConfig?.specProvider
        ? `Tavily Search and ${processorName(aiConfig.specProvider)}`
        : "Tavily Search";
    case "brave":
      return aiConfig?.specProvider
        ? `Brave Search API and ${processorName(aiConfig.specProvider)}`
        : "Brave Search API";
    case "serper":
      return aiConfig?.specProvider
        ? `Serper and ${processorName(aiConfig.specProvider)}`
        : "Serper";
    case "mock":
      return "the local discovery simulator";
    default:
      return "the configured search discovery service";
  }
}
