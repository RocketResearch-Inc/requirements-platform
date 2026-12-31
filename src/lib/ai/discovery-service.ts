/**
 * Pure domain services for:
 * 1. Optional Pro batched adaptive interview follow-up questions.
 * 2. Optional Pro provider-agnostic external existing-solution discovery.
 *
 * Enforces authentication, admission, Pro gating, private-project protection,
 * monthly quota consumption with automatic refund on failure, and non-PII
 * structured diagnostic logging.
 */

import type { PlatformConfig } from "../config.ts";
import {
  isAdmittedAccount,
  isProMemberActive,
  type EntitlementUser,
  type ProjectVisibility,
} from "../entitlements.ts";
import {
  buildMatrixRequirementRefs,
  type AlternativeCandidate,
  type RejectedCandidateRef,
} from "../existing-solutions.ts";
import type { RequirementDraftInput } from "../validation.ts";
import type { AiAssistConfig } from "./config.ts";
import {
  discoveryProcessorName,
  type AiDiscoveryConfig,
} from "./discovery-config.ts";
import {
  createDiscoveryProviderAdapter,
  type AdaptiveInterviewQuestion,
  type DiscoveryProviderAdapter,
  type GroundedAnswer,
} from "./discovery-providers.ts";
import type { AiQuotaSnapshot, ConsumeAiQuota } from "./service.ts";

function parseVisibility(raw: unknown): ProjectVisibility | null {
  return raw === "PUBLIC" || raw === "PRIVATE" ? raw : null;
}

function cleanStr(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\0/g, "").trim().slice(0, maxLen);
}

function cleanStringArray(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((x): x is string => typeof x === "string")
    .map((x) => x.replace(/\0/g, "").trim().slice(0, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

function parseRejectedCandidatesInput(raw: unknown): RejectedCandidateRef[] {
  if (!Array.isArray(raw)) return [];
  const out: RejectedCandidateRef[] = [];
  const seen = new Set<string>();
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = cleanStr(rec.name, 60);
    if (name.length < 2) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const reason = cleanStr(rec.reason, 140) || null;
    out.push({ name, reason });
  }
  return out;
}
function parseRequirementsInput(raw: unknown): RequirementDraftInput[] {
  if (!Array.isArray(raw)) return [];
  const out: RequirementDraftInput[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const title = cleanStr(rec.title, 260);
    if (title.length < 3) continue;
    const priority =
      typeof rec.priority === "string" && rec.priority.trim().toUpperCase() === "NICE_TO_HAVE"
        ? "NICE_TO_HAVE"
        : "MUST_HAVE";
    out.push({ title, priority });
  }
  return out;
}

function emitDiscoveryDiagnostic(entry: {
  event: "ai.discovery";
  action: "interview-questions" | "discover-solutions";
  provider: string;
  model: string;
  statusCode: number;
  outcome: "ok" | "quota_denied" | "validation_failed" | "provider_error" | "refund_failed";
  latencyMs: number;
  errorCode?: string;
  refunded?: boolean;
}) {
  const line = JSON.stringify(entry);
  if (entry.outcome === "ok") console.info(line);
  else console.warn(line);
}

export type AdaptiveInterviewOutcome =
  | { ok: true; statusCode: 200; questions: AdaptiveInterviewQuestion[]; quota?: AiQuotaSnapshot }
  | {
      ok: false;
      statusCode: 400 | 401 | 403 | 429 | 502 | 503;
      error: string;
      upgradeRequired?: boolean;
      quota?: AiQuotaSnapshot;
    };

export async function generateAdaptiveInterviewQuestions(params: {
  user: EntitlementUser | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  aiConfig: AiAssistConfig;
  adapter?: DiscoveryProviderAdapter;
  consumeQuota?: ConsumeAiQuota;
}): Promise<AdaptiveInterviewOutcome> {
  const {
    user,
    rawBody,
    config,
    aiConfig,
    adapter = createDiscoveryProviderAdapter(),
    consumeQuota,
  } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to use adaptive AI interview questions." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to use AI assist." };
  }
  if (!aiConfig.specAssistEnabled || !aiConfig.specProvider) {
    return { ok: false, statusCode: 503, error: "AI spec assistant is disabled on this deployment." };
  }
  if (aiConfig.requirePro && !isProMemberActive(user)) {
    return {
      ok: false,
      statusCode: 403,
      upgradeRequired: true,
      error: `Adaptive AI interview questions are included with Pro membership (${config.proAnnualPriceLabel}).`,
    };
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, statusCode: 400, error: "Request body must be a JSON object." };
  }

  const body = rawBody as Record<string, unknown>;
  const visibility = parseVisibility(body.visibility);
  if (!visibility) {
    return { ok: false, statusCode: 400, error: "Specify the visibility before sending content." };
  }
  if (visibility === "PRIVATE" && !aiConfig.allowPrivateProjects) {
    return {
      ok: false,
      statusCode: 403,
      error: "AI generation is disabled for private drafts on this deployment.",
    };
  }

  const idea = cleanStr(body.idea, 1200);
  if (idea.length < 10) {
    return {
      ok: false,
      statusCode: 400,
      error: "Describe your idea in at least 10 characters before requesting AI follow-up questions.",
    };
  }

  let quota: AiQuotaSnapshot | undefined;
  let releaseQuota: (() => Promise<void>) | undefined;
  if (consumeQuota) {
    const consumed = await consumeQuota();
    if (!consumed.ok) {
      emitDiscoveryDiagnostic({
        event: "ai.discovery",
        action: "interview-questions",
        provider: aiConfig.specProvider,
        model: aiConfig.specModel,
        statusCode: consumed.statusCode,
        outcome: "quota_denied",
        latencyMs: 0,
      });
      return {
        ok: false,
        statusCode: consumed.statusCode,
        error: consumed.error,
        quota: consumed.quota,
      };
    }
    quota = consumed.quota;
    releaseQuota = consumed.release;
  }

  const startedAt = Date.now();
  try {
    const questions = await adapter.generateInterviewQuestions(
      {
        idea,
        categoryLabel: cleanStr(body.categoryLabel, 80) || undefined,
        existingTools: cleanStringArray(body.existingTools, 8, 60),
        currentRequirements: cleanStringArray(body.currentRequirements, 20, 180),
      },
      aiConfig,
    );
    emitDiscoveryDiagnostic({
      event: "ai.discovery",
      action: "interview-questions",
      provider: aiConfig.specProvider,
      model: aiConfig.specModel,
      statusCode: 200,
      outcome: "ok",
      latencyMs: Date.now() - startedAt,
    });
    return { ok: true, statusCode: 200, questions, quota };
  } catch (err) {
    let refunded = false;
    if (releaseQuota) {
      try {
        await releaseQuota();
        refunded = true;
      } catch {
        emitDiscoveryDiagnostic({
          event: "ai.discovery",
          action: "interview-questions",
          provider: aiConfig.specProvider,
          model: aiConfig.specModel,
          statusCode: 502,
          outcome: "refund_failed",
          latencyMs: Date.now() - startedAt,
        });
      }
    }
    const msg = err instanceof Error ? err.message : "";
    const isValidation = /Invalid AI response/i.test(msg);
    emitDiscoveryDiagnostic({
      event: "ai.discovery",
      action: "interview-questions",
      provider: aiConfig.specProvider,
      model: aiConfig.specModel,
      statusCode: 502,
      outcome: isValidation ? "validation_failed" : "provider_error",
      latencyMs: Date.now() - startedAt,
      refunded,
    });
    return {
      ok: false,
      statusCode: 502,
      error: refunded
        ? "Could not generate follow-up questions right now. Your monthly allowance was not charged."
        : "Could not generate follow-up questions right now. Please try again shortly.",
    };
  }
}

export type ExternalDiscoveryOutcome =
  | {
      ok: true;
      statusCode: 200;
      candidates: AlternativeCandidate[];
      groundingUrls: string[];
      groundedAnswer?: GroundedAnswer;
      provider: string;
      processorLabel: string;
      transientOnly: boolean;
      quota?: AiQuotaSnapshot;
    }
  | {
      ok: false;
      statusCode: 400 | 401 | 403 | 429 | 502 | 503;
      error: string;
      upgradeRequired?: boolean;
      quota?: AiQuotaSnapshot;
    };

export async function discoverExternalAlternativeSolutions(params: {
  user: EntitlementUser | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  aiConfig: AiAssistConfig;
  discoveryConfig: AiDiscoveryConfig;
  adapter?: DiscoveryProviderAdapter;
  consumeQuota?: ConsumeAiQuota;
}): Promise<ExternalDiscoveryOutcome> {
  const {
    user,
    rawBody,
    config,
    aiConfig,
    discoveryConfig,
    adapter = createDiscoveryProviderAdapter(),
    consumeQuota,
  } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to run external solution discovery." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to use external discovery." };
  }
  if (!discoveryConfig.enabled || !discoveryConfig.provider) {
    return {
      ok: false,
      statusCode: 503,
      error: "External solution discovery is disabled on this deployment.",
    };
  }
  if (discoveryConfig.requirePro && !isProMemberActive(user)) {
    return {
      ok: false,
      statusCode: 403,
      upgradeRequired: true,
      error: `1-click external solution discovery is included with Pro membership (${config.proAnnualPriceLabel}). You can still use the free Copy Research Prompt + Import JSON workflow.`,
    };
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, statusCode: 400, error: "Request body must be a JSON object." };
  }

  const body = rawBody as Record<string, unknown>;
  const visibility = parseVisibility(body.visibility);
  if (!visibility) {
    return { ok: false, statusCode: 400, error: "Specify the visibility before sending content." };
  }
  if (visibility === "PRIVATE" && !discoveryConfig.allowPrivateProjects) {
    return {
      ok: false,
      statusCode: 403,
      error:
        "External web discovery is blocked for private specifications to protect confidentiality. Use internal search or manual evaluation instead.",
    };
  }

  const title = cleanStr(body.title, 180);
  // Inspect up to the request limit before extracting the bounded prompt sections.
  // A short prefix can discard the entire budget and hands-on test.
  const description = cleanStr(body.description, 24 * 1024);
  const deliverable = cleanStr(body.deliverable, 400);
  const requirements = buildMatrixRequirementRefs(parseRequirementsInput(body.requirements));

  if (title.length < 4 && description.length < 20) {
    return {
      ok: false,
      statusCode: 400,
      error: "Provide a specification title or problem description before searching external solutions.",
    };
  }
  if (requirements.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      error: "Add at least one requirement before running external solution discovery.",
    };
  }

  let quota: AiQuotaSnapshot | undefined;
  let releaseQuota: (() => Promise<void>) | undefined;
  if (consumeQuota) {
    const consumed = await consumeQuota();
    if (!consumed.ok) {
      emitDiscoveryDiagnostic({
        event: "ai.discovery",
        action: "discover-solutions",
        provider: discoveryConfig.provider,
        model: discoveryConfig.model,
        statusCode: consumed.statusCode,
        outcome: "quota_denied",
        latencyMs: 0,
      });
      return {
        ok: false,
        statusCode: consumed.statusCode,
        error: consumed.error,
        quota: consumed.quota,
      };
    }
    quota = consumed.quota;
    releaseQuota = consumed.release;
  }

  const startedAt = Date.now();
  try {
    const result = await adapter.discoverExternalSolutions(
      {
        title: title || "Software specification",
        description,
        deliverable,
        tags: cleanStringArray(body.tags, 6, 40),
        requirements,
        existingCandidateNames: cleanStringArray(body.existingCandidateNames, 8, 60),
        rejectedCandidates: parseRejectedCandidatesInput(body.rejectedCandidates),
      },
      discoveryConfig,
      aiConfig,
    );
    emitDiscoveryDiagnostic({
      event: "ai.discovery",
      action: "discover-solutions",
      provider: discoveryConfig.provider,
      model: discoveryConfig.model,
      statusCode: 200,
      outcome: "ok",
      latencyMs: Date.now() - startedAt,
    });
    return {
      ok: true,
      statusCode: 200,
      candidates: result.candidates,
      groundingUrls: result.groundingUrls,
      groundedAnswer: result.groundedAnswer,
      provider: discoveryConfig.provider,
      processorLabel: discoveryProcessorName(discoveryConfig.provider, aiConfig),
      transientOnly: discoveryConfig.transientOnly,
      quota,
    };
  } catch (err) {
    let refunded = false;
    if (releaseQuota) {
      try {
        await releaseQuota();
        refunded = true;
      } catch {
        emitDiscoveryDiagnostic({
          event: "ai.discovery",
          action: "discover-solutions",
          provider: discoveryConfig.provider,
          model: discoveryConfig.model,
          statusCode: 502,
          outcome: "refund_failed",
          latencyMs: Date.now() - startedAt,
        });
      }
    }
    const msg = err instanceof Error ? err.message : "";
    const isValidation = /Invalid discovery JSON|Invalid AI response/i.test(msg);
    emitDiscoveryDiagnostic({
      event: "ai.discovery",
      action: "discover-solutions",
      provider: discoveryConfig.provider,
      model: discoveryConfig.model,
      statusCode: 502,
      outcome: isValidation ? "validation_failed" : "provider_error",
      latencyMs: Date.now() - startedAt,
      refunded,
    });
    return {
      ok: false,
      statusCode: 502,
      error: refunded
        ? "External solution discovery could not complete right now. Your monthly allowance was not charged."
        : "External solution discovery could not complete right now. Please try again shortly.",
    };
  }
}
