/**
 * Pure Existing Solution Discovery & Requirements Coverage Matrix engine.
 *
 * Supports:
 * 1. Dynamic scoring & ranking of existing software candidates against the
 *    current spec's Must-Have / Nice-to-Have requirements, strictly separating
 *    unverified claims, documented evidence, and human-verified fit, plus
 *    evaluating comparable candidate prices against a hard budget ceiling.
 * 2. Clickable cell evidence with explicit provenance (`DOCUMENTED`,
 *    `COMMUNITY_TESTED`, `REQUESTER_CONFIRMED`) and uncertainty notes.
 * 3. Zero-cost BYO-AI research prompt generation (separating reference tools
 *    from explicitly rejected candidates) + strict, XSS-safe JSON import
 *    (`getreqs.alternatives.v1`).
 * 4. Order-invariant, round-robin internal GetReqs public catalog matching.
 */

import type { RequirementDraftInput } from "./validation.ts";

export const ALTERNATIVES_SCHEMA_VERSION = "getreqs.alternatives.v1";

export type AlternativeCellStatus = "MET" | "PARTIAL" | "UNMET" | "UNKNOWN";

export type AlternativeEvidenceSource =
  | "DOCUMENTED"
  | "COMMUNITY_TESTED"
  | "REQUESTER_CONFIRMED";

export type AlternativeCandidateKind =
  | "EXISTING_PRODUCT"
  | "GETREQS_SPEC"
  | "GETREQS_SOLUTION";

export interface AlternativeObservationRecord {
  status: AlternativeCellStatus;
  handsOnNotes: string;
  verifiedContextKey: string | null;
  recordedAt?: string;
}

export interface AlternativeClauseEvidenceRecord {
  clauseId?: string | null;
  clause: string;
  verdict: "PROVEN" | "DENIED" | "UNPROVEN";
  quote: string | null;
  sourceUrl: string | null;
  reason?: string | null;
}

export interface AlternativeAssessment {
  requirementKey: string;
  status: AlternativeCellStatus;
  source: AlternativeEvidenceSource;
  evidence: string | null;
  clauseEvidence?: AlternativeClauseEvidenceRecord[];
  handsOnNotes?: string | null;
  verifiedContextKey?: string | null;
  verifiedStatus?: AlternativeCellStatus | null;
  verifiedIdentityKey?: string | null;
  verifiedPlan?: string | null;
  previousObservation?: AlternativeObservationRecord | null;
  sourceUrl: string | null;
  uncertainty: string | null;
}

export type PlanCurrencyCode = "USD" | "EUR" | "GBP";
export type PlanCadence = "free" | "one-time" | "month" | "year";

export interface StructuredCandidatePlan {
  amount: number;
  currency: PlanCurrencyCode | null;
  cadence: PlanCadence;
  tierName?: string | null;
  isCompleteTotal: boolean;
}

export interface AlternativeCandidate {
  id: string;
  name: string;
  kind: AlternativeCandidateKind;
  url: string | null;
  summary: string | null;
  pricing: string | null;
  plan?: StructuredCandidatePlan | null;
  pricingSource?: "DOCUMENTED" | "MANUAL";
  pricingConflict?: string | null;
  pricingConflictPlan?: StructuredCandidatePlan | null;
  pricingConflictSourceUrl?: string | null;
  planSourceUrl?: string | null;
  identityNote?: string | null;
  rejected?: boolean;
  rejectionReason?: string | null;
  assessments: AlternativeAssessment[];
}

export type CandidateOutcome =
  | "COMPLETE_MATCH"
  | "DOCUMENTED_MATCH"
  | "PARTIAL_MATCH"
  | "DEALBREAKER_FAILED"
  | "NEEDS_VERIFICATION";

export type BudgetFitStatus =
  | "NONE"
  | "ADVISORY"
  | "WITHIN_CEILING"
  | "EXCEEDS_CEILING"
  | "UNKNOWN";

export interface BudgetEvaluation {
  status: BudgetFitStatus;
  note: string | null;
}

export interface CandidateCoverageScore {
  candidate: AlternativeCandidate;
  mustTotal: number;
  mustMet: number;
  verifiedMustMet: number;
  documentedMustMet: number;
  unverifiedMustMet: number;
  mustPartial: number;
  mustUnmet: number;
  mustUnknown: number;
  niceTotal: number;
  niceMet: number;
  verifiedCellCount: number;
  assessedCellCount: number;
  totalCellCount: number;
  isUnassessed: boolean;
  matchPercent: number;
  verifiedPercent: number;
  budgetEvaluation: BudgetEvaluation;
  unmetMustKeys: string[];
  unknownMustKeys: string[];
  unverifiedMustKeys: string[];
  staleMustKeys: string[];
  remainingGapKeys: string[];
  outcome: CandidateOutcome;
}

export interface MatrixRequirementRef {
  key: string;
  title: string;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
}

export function buildMatrixRequirementRefs(
  requirements: readonly RequirementDraftInput[],
): MatrixRequirementRef[] {
  return requirements
    .filter((r) => r.title.trim().length > 0)
    .map((r, idx) => ({
      key: `REQ-${idx + 1}`,
      title: r.title.trim(),
      priority: r.priority,
    }));
}

export function sanitizeExternalHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 500) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function getCandidateCell(
  candidate: AlternativeCandidate,
  requirementKey: string,
): AlternativeAssessment {
  const existing = candidate.assessments.find((a) => a.requirementKey === requirementKey);
  if (existing) return existing;
  return {
    requirementKey,
    status: "UNKNOWN",
    source: "DOCUMENTED",
    evidence: null,
    sourceUrl: null,
    uncertainty: "Not yet evaluated against this requirement.",
  };
}

const GENERIC_PLACEHOLDER_EVIDENCE =
  /^(?:unverified|not (?:yet )?(?:verified|tested|confirmed)|unknown|tbd|n\/a|pending|no evidence|see (?:the )?(?:product )?(?:website|site|docs?|page|listing)|check (?:the )?(?:website|docs?)|needs (?:hands-on )?(?:confirmation|verification|testing))\b/i;

const CONTRADICTORY_UNCERTAINTY =
  /\b(?:unverified|not (?:yet )?(?:verified|tested|confirmed)|needs (?:hands-on )?(?:confirmation|verification|testing))\b/i;

function isSubstantiveText(raw: string | null | undefined): boolean {
  const note = raw?.trim() ?? "";
  return note.length >= 8 && !GENERIC_PLACEHOLDER_EVIDENCE.test(note);
}

function unresolved(cell: AlternativeAssessment): boolean {
  const uncertainty = cell.uncertainty?.trim() ?? "";
  return GENERIC_PLACEHOLDER_EVIDENCE.test(uncertainty) || CONTRADICTORY_UNCERTAINTY.test(uncertainty);
}

function hasEvidenceNote(cell: AlternativeAssessment): boolean {
  if (cell.status === "UNKNOWN") return false;
  if (unresolved(cell)) return false;
  return isSubstantiveText(cell.evidence);
}

/**
 * Extracts a normalized vendor/store identity key from an https:// URL so
 * same-name candidates from different domains or app store listings are never
 * silently merged together.
 */
export function extractCandidateIdentityKey(rawUrl: string | null | undefined): string | null {
  const clean = sanitizeExternalHttpsUrl(rawUrl);
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (host === "apps.apple.com" || host === "itunes.apple.com") {
      const idMatch = parsed.pathname.match(/\/id(\d+)\b/i);
      if (idMatch) return `appstore:${idMatch[1]}`;
    }
    if (host === "play.google.com") {
      const pkg = parsed.searchParams.get("id")?.trim();
      if (pkg) return `playstore:${pkg}`;
    }
    if (host === "github.com" || host === "gitlab.com") {
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (host === "gitlab.com" && parts.length > 2) {
        const boundary = parts.indexOf("-");
        return host + ":" + parts.slice(0, boundary < 0 ? parts.length : boundary).join("/");
      }
      if (parts.length >= 2) return `${host}:${parts[0].toLowerCase()}/${parts[1].toLowerCase()}`;
    }
    if (["github.com", "gitlab.com", "apps.apple.com", "itunes.apple.com", "play.google.com"].includes(host)) {
      return "listing:" + parsed.origin + parsed.pathname + parsed.search;
    }
    return "host:" + host + (parsed.port ? ":" + parsed.port : "");
  } catch {
    return null;
  }
}

export function areCandidateIdentitiesCompatible(
  existingUrl: string | null | undefined,
  incomingUrl: string | null | undefined,
): boolean {
  const a = extractCandidateIdentityKey(existingUrl);
  const b = extractCandidateIdentityKey(incomingUrl);
  // A URL-less update may supply a price for one known candidate. A newly
  // identified vendor must never inherit observations from an anonymous row.
  return !b || a === b;
}

/**
 * Computes a deterministic fingerprint of test conditions (platform, primary
 * task, hands-on verification scenario, and requirement text) so cosmetic
 * title edits preserve verified checks while device/version/scenario changes
 * flag prior hands-on checks for re-verification.
 */
export function computeVerificationContextKey(input: {
  description?: string | null;
  requirementTitle: string;
}): string {
  const desc = (input.description ?? "").replace(/\0/g, "");
  const platform =
    desc.match(/^\s*-\s*\*\*Platform\s*\/\s*device\s*&\s*input:\*\*\s*(.+)$/im)?.[1]?.trim() ??
    desc.match(/^\s*(?:-\s*)?Platform(?:\s*(?:\/|&)\s*[^:\n]+)?:\s*(.+)$/im)?.[1]?.trim() ??
    "";
  const primaryTask =
    desc.match(/^\s*-\s*\*\*Primary task:\*\*\s*(.+)$/im)?.[1]?.trim() ??
    desc.match(/^\s*(?:-\s*)?Primary tasks?:\s*(.+)$/im)?.[1]?.trim() ??
    "";
  const verMatch =
    desc.match(/##\s+Hands-On Verification Scenario\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/i) ??
    desc.match(/^\s*(?:-\s*)?Hands-on verification scenario:\s*(.+)$/im);
  const verification = (verMatch?.[1] ?? "").replace(/\s+/g, " ").trim();
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();
  return JSON.stringify([
    norm(platform),
    norm(primaryTask),
    norm(verification),
    norm(input.requirementTitle),
  ]);
}

export function canConfirmObservation(cell: AlternativeAssessment): boolean {
  const normalize = (value?: string | null) => (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return isCellHumanVerified(cell) && (!isCellVerdictFlipped(cell) ||
    normalize(cell.handsOnNotes) !== normalize(cell.previousObservation?.handsOnNotes));
}

export function isCellVerdictFlipped(cell: AlternativeAssessment): boolean {
  return Boolean(
    (cell.source === "REQUESTER_CONFIRMED" || cell.source === "COMMUNITY_TESTED") &&
    cell.verifiedStatus &&
    cell.verifiedStatus !== cell.status,
  );
}

export function isCellHumanVerified(cell: AlternativeAssessment): boolean {
  if (cell.source !== "REQUESTER_CONFIRMED" && cell.source !== "COMMUNITY_TESTED") {
    return false;
  }
  if (cell.status === "UNKNOWN") return false;
  if (unresolved(cell)) return false;
  // Only legacy saved assessments use the single evidence field for observations.
  if (cell.handsOnNotes !== undefined || cell.verifiedContextKey != null) {
    return isSubstantiveText(cell.handsOnNotes);
  }
  return isSubstantiveText(cell.evidence);
}

export function isCellVerificationStale(
  cell: AlternativeAssessment,
  currentContextKey?: string | null,
  options?: { candidateUrl?: string | null; pricing?: string | null },
): boolean {
  if (isCellVerdictFlipped(cell)) return true;
  if (!isCellHumanVerified(cell)) return false;
  if (cell.verifiedIdentityKey !== undefined && options && "candidateUrl" in options &&
      extractCandidateIdentityKey(options.candidateUrl) !== cell.verifiedIdentityKey) return true;
  if (cell.verifiedPlan !== undefined && options && "pricing" in options &&
      (options.pricing?.trim() || null) !== cell.verifiedPlan) return true;
  if (!cell.verifiedContextKey || !currentContextKey) return false;
  return cell.verifiedContextKey !== currentContextKey;
}

export function isCellUntouched(cell: AlternativeAssessment): boolean {
  return (
    cell.status === "UNKNOWN" &&
    !cell.evidence?.trim() &&
    !cell.handsOnNotes?.trim() &&
    !cell.sourceUrl?.trim() &&
    cell.source === "DOCUMENTED"
  );
}

/**
 * Distinguishes substantiated documented claims from blank, placeholder, or
 * explicitly unverified assertions so unsupported `MET` or `UNMET` cells never
 * masquerade as verified fit or falsely disqualify a candidate.
 */
export function isCellSubstantiated(cell: AlternativeAssessment): boolean {
  if (cell.source !== "DOCUMENTED") return isCellHumanVerified(cell);
  return hasEvidenceNote(cell) && Boolean(sanitizeExternalHttpsUrl(cell.sourceUrl));
}

type CurrencyCode = PlanCurrencyCode;
type PriceCadence = PlanCadence;

interface ParsedPricePoint {
  amount: number;
  currency: CurrencyCode | null;
  cadence: PriceCadence;
}

const VALID_PLAN_CURRENCIES = new Set<PlanCurrencyCode>(["USD", "EUR", "GBP"]);
const VALID_PLAN_CADENCES = new Set<PlanCadence>(["free", "one-time", "month", "year"]);

export function parseStructuredCandidatePlan(raw: unknown): StructuredCandidatePlan | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawCadence = typeof rec.cadence === "string" ? rec.cadence.trim().toLowerCase() : "";
  if (!VALID_PLAN_CADENCES.has(rawCadence as PlanCadence)) return null;
  const cadence = rawCadence as PlanCadence;

  const isCompleteTotal = rec.isCompleteTotal === true;
  const tierName =
    typeof rec.tierName === "string" ? rec.tierName.replace(/\s+/g, " ").trim().slice(0, 60) || null : null;

  if (cadence === "free") {
    if (rec.amount !== 0) return null;
    return { amount: 0, currency: null, cadence: "free", tierName, isCompleteTotal };
  }

  const amount = typeof rec.amount === "number" ? rec.amount : Number.NaN;
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-7) return null;

  const rawCurrency = typeof rec.currency === "string" ? rec.currency.trim().toUpperCase() : "";
  const currency = VALID_PLAN_CURRENCIES.has(rawCurrency as PlanCurrencyCode)
    ? (rawCurrency as PlanCurrencyCode)
    : null;
  if (!currency) return null;

  return {
    amount: Math.round(amount * 100) / 100,
    currency,
    cadence,
    tierName,
    isCompleteTotal,
  };
}

export function formatStructuredPlan(plan: StructuredCandidatePlan): string {
  const trimmedTier = plan.tierName?.trim() ?? "";
  const isFree = plan.cadence === "free" || plan.amount === 0;
  const redundantFreeTier = isFree && /^free(?:\s+(?:tier|plan|edition|version))?$/i.test(trimmedTier);
  const tierPrefix = trimmedTier && !redundantFreeTier ? `${trimmedTier}: ` : "";
  const suffix = plan.isCompleteTotal ? "" : " (starting / incomplete total)";
  if (isFree) {
    return `${tierPrefix}Free${suffix}`;
  }
  const symbol = plan.currency === "EUR" ? "€" : plan.currency === "GBP" ? "£" : "$";
  const amountText = Number.isInteger(plan.amount) ? String(plan.amount) : plan.amount.toFixed(2);
  const cadenceLabel =
    plan.cadence === "one-time" ? " one-time" : plan.cadence === "month" ? "/month" : "/year";
  return `${tierPrefix}${symbol}${amountText}${cadenceLabel}${suffix}`;
}

function parseCurrencySymbol(raw: string): CurrencyCode | null {
  if (/\$|usd/i.test(raw)) return "USD";
  if (/€|eur/i.test(raw)) return "EUR";
  if (/£|gbp/i.test(raw)) return "GBP";
  return null;
}

function extractPricePoints(
  text: string,
  options?: { isBudgetCeiling?: boolean },
): ParsedPricePoint[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  const points: ParsedPricePoint[] = [];

  // Requester hard-ceiling chips like "Free / open-source (hard ceiling — do not exceed)"
  // express a free-only ceiling, whereas candidate "Open source" licensing alone never proves $0.
  if (
    options?.isBudgetCeiling &&
    /^(?:free(?:\s*(?:\/|or)\s*open[- ]?source)?|no\s+cost|[$€£]0(?:\.00)?)(?:[.!]|\s*\(hard ceiling[^)]*\))?$/i.test(
      cleaned,
    )
  ) {
    return [{ amount: 0, currency: null, cadence: "free" }];
  }

  // Licensing, trial periods and restricted free tiers do not prove a zero price.
  if (/^(?:free(?: of charge)?|no cost|[$€£]0(?:\.00)?)(?:[.!]|\s*\(hard ceiling[^)]*\))?$/i.test(cleaned)) {
    return [{ amount: 0, currency: null, cadence: "free" }];
  }

  // Reject unsupported dollar currencies, ranges, approximate/discounted/tax-excluded,
  // promotional/intro periods, unknown free-vs-paid tiers, and incomplete totals.
  const isCandidate = !options?.isBudgetCeiling;
  if (
    /\b(?:CAD|AUD|NZD|HKD|SGD|MXN|BRL|TWD)\b|\b(?!US\$|USD\$)[a-z]+\$|\d\s*(?:[-–—]|to)\s*[$€£]?\d/i.test(cleaned) ||
    /\b(?:as low as|at least|plus\s+(?:a\s+)?(?:[a-z]+\s+){0,2}(?:fees?|tax|vat|extras?|upgrades?|add-?ons?|required)|from|starting(?:\s+at)?|starts?\s+at|pro\s+tier\s+extra|tier\s+extra|extra\s+for|add-?ons?\s+(?:extra|required)|mandatory\s+fees?|base\s+plan|required\s+upgrade|introductory|intro\s+price|(?:for\s+(?:the\s+)?)?first\s+(?:\d+\s+)?(?:days?|weeks?|months?|years?|quarter|billing\s+period)(?:\s+only)?|free\s+(?:tier|plan|version|edition))\b|\+/i.test(cleaned) ||
    (isCandidate &&
      /(?:^|[\s(])~\s*[$€£]|\b(?:approx(?:\.|imately)?|around|up\s+to|excl(?:udes?|uding)?\.?\s*(?:vat|tax|fees?)|before\s+(?:vat|tax|fees?)|promo(?:tional)?|discount(?:ed)?|coupon|student|academic|education(?:al)?|early[- ]?bird|beta\s+pricing|free\s+for\s+(?:personal|non[- ]?commercial))\b/i.test(
        cleaned,
      ))
  ) {
    return [];
  }
  const priceRegex = /(US\$|USD\s*\$?|EUR\s*€?|GBP\s*£?|[$€£])\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?![\d.,]\d|\d)/gi;
  for (const match of cleaned.matchAll(priceRegex)) {
    const currency = parseCurrencySymbol(match[1]);
    const amount = Number(match[2].replaceAll(",", ""));
    if (!Number.isFinite(amount)) return [];
    const before = cleaned.slice(0, match.index).trimEnd();
    const after = cleaned.slice(match.index + match[0].length).trimStart();
    const period =
      after.match(/^(?:(?:\/|per\b|a\b)\s*)?(yr|year(?:ly)?|annual(?:ly)?|mo|month(?:ly)?|one[- ]?time|lifetime|once)\b/i)?.[1] ??
      before.match(/\b(yearly|annual(?:ly)?|monthly|one[- ]?time|lifetime|once)(?:\s+(?:purchase|license|fee|payment|under|below|max(?:imum)?|up\s+to))*\s*:?$/i)?.[1];
    if (!period) return [];
    const cadence = /^(?:yr|year|annual)/i.test(period) ? "year" :
      /^mo/i.test(period) ? "month" : "one-time";
    points.push({ amount, currency, cadence });
  }
  return points;
}

/**
 * Evaluates a candidate's stated pricing against a requester's budget line.
 * - Flexible targets remain strictly advisory.
 * - Hard ceilings disqualify candidates with a directly comparable price above
 *   the ceiling (normalizing monthly <-> annual cleanly in the same currency).
 * - Missing or ambiguous currency/cadence/tier leaves budget fit `UNKNOWN`.
 */
export function evaluateCandidateBudgetFit(
  candidatePricing: string | null | undefined,
  budgetText: string | null | undefined,
  options?: { pricingConflict?: string | null; plan?: StructuredCandidatePlan | null },
): BudgetEvaluation {
  const budget = budgetText?.trim() ?? "";
  if (!budget) return { status: "NONE", note: null };

  const isHardCeiling = !/\(target\b[^)]*\)$/i.test(budget) && /\b(?:hard ceiling|do not exceed|maximum|max\b)\b/i.test(budget);
  if (!isHardCeiling) {
    return { status: "ADVISORY", note: "Flexible budget target (advisory only)." };
  }

  if (options?.pricingConflict?.trim()) {
    return {
      status: "UNKNOWN",
      note: `Unresolved price conflict ("${candidatePricing ?? "unknown"}" vs. imported "${options.pricingConflict.trim()}"). Confirm which tier applies.`,
    };
  }

  const ceilingPoints = extractPricePoints(budget, { isBudgetCeiling: true });
  if (ceilingPoints.length === 0) {
    return {
      status: "UNKNOWN",
      note: "Hard ceiling amount or cadence could not be parsed cleanly.",
    };
  }

  // Prefer structured plan fields when supplied (pure numeric/currency comparison, zero prose regexes).
  let candidatePoints: ParsedPricePoint[];
  let displayPricing = candidatePricing?.trim() ?? "";
  if (options?.plan) {
    displayPricing = displayPricing || formatStructuredPlan(options.plan);
    if (!options.plan.isCompleteTotal) {
      return {
        status: "UNKNOWN",
        note: "Plan price is marked starting or incomplete — confirm total required tier cost against hard ceiling.",
      };
    }
    candidatePoints = [
      {
        amount: options.plan.amount,
        currency: options.plan.currency,
        cadence: options.plan.cadence,
      },
    ];
  } else {
    if (!displayPricing || /\bunknown\b/i.test(displayPricing)) {
      return {
        status: "UNKNOWN",
        note: "Candidate price is unknown; verify tier and billing period against hard ceiling.",
      };
    }
    candidatePoints = extractPricePoints(displayPricing);
  }

  if (candidatePoints.length !== 1) {
    return {
      status: "UNKNOWN",
      note: "Currency, billing period, or tier is ambiguous against the hard ceiling.",
    };
  }

  // Free candidate always satisfies any hard ceiling.
  if (candidatePoints.some((p) => p.cadence === "free" || p.amount === 0)) {
    return { status: "WITHIN_CEILING", note: "Within hard ceiling (free)." };
  }

  // Free-only ceiling disqualifies any paid-only candidate.
  const freeOnlyCeiling = ceilingPoints.every((p) => p.cadence === "free" || p.amount === 0);
  if (freeOnlyCeiling) {
    return {
      status: "EXCEEDS_CEILING",
      note: `Exceeds free-only hard ceiling (${displayPricing}).`,
    };
  }

  let comparedAny = false;
  for (const cand of candidatePoints) {
    for (const ceil of ceilingPoints) {
      if (cand.currency && ceil.currency && cand.currency !== ceil.currency) continue;
      if (cand.cadence === "one-time" && ceil.cadence === "one-time") {
        comparedAny = true;
        if (cand.amount <= ceil.amount) {
          return {
            status: "WITHIN_CEILING",
            note: `Within one-time hard ceiling (${displayPricing}).`,
          };
        }
      } else if (
        (cand.cadence === "year" || cand.cadence === "month") &&
        (ceil.cadence === "year" || ceil.cadence === "month")
      ) {
        comparedAny = true;
        const candAnnual = cand.cadence === "month" ? cand.amount * 12 : cand.amount;
        const ceilAnnual = ceil.cadence === "month" ? ceil.amount * 12 : ceil.amount;
        if (candAnnual <= ceilAnnual + 0.001) {
          return {
            status: "WITHIN_CEILING",
            note: `Within recurring hard ceiling (${displayPricing}).`,
          };
        }
      }
    }
  }

  if (comparedAny) {
    return {
      status: "EXCEEDS_CEILING",
      note: `Exceeds hard ceiling (${displayPricing} vs. ${budget}).`,
    };
  }

  return {
    status: "UNKNOWN",
    note: "Pricing cadence or currency could not be compared directly against the hard ceiling.",
  };
}

export function scoreAlternativeCandidate(
  candidate: AlternativeCandidate,
  requirements: readonly MatrixRequirementRef[],
  options?: { budgetText?: string | null; description?: string | null },
): CandidateCoverageScore {
  let mustTotal = 0;
  let mustMet = 0;
  let verifiedMustMet = 0;
  let documentedMustMet = 0;
  let unverifiedMustMet = 0;
  let mustPartial = 0;
  let mustUnmet = 0;
  let mustUnknown = 0;
  let niceTotal = 0;
  let niceMet = 0;
  let verifiedNiceMet = 0;
  let verifiedCellCount = 0;
  let assessedCellCount = 0;

  const unmetMustKeys: string[] = [];
  const unknownMustKeys: string[] = [];
  const unverifiedMustKeys: string[] = [];
  const staleMustKeys: string[] = [];
  const remainingGapKeys: string[] = [];

  for (const req of requirements) {
    const cell = getCandidateCell(candidate, req.key);
    if (cell.status !== "UNKNOWN") {
      assessedCellCount += 1;
    }
    const ctxKey =
      options?.description !== undefined
        ? computeVerificationContextKey({
            description: options.description,
            requirementTitle: req.title,
          })
        : null;
    const rawHumanVerified = isCellHumanVerified(cell);
    const stale =
      rawHumanVerified &&
      isCellVerificationStale(cell, ctxKey, { candidateUrl: candidate.url, pricing: candidate.pricing });
    const humanVerified = rawHumanVerified && !stale;
    const substantiated = isCellSubstantiated(cell) && !stale;
    if (humanVerified) {
      verifiedCellCount += 1;
    }

    if (req.priority === "MUST_HAVE") {
      mustTotal += 1;
      if (cell.status === "MET") {
        mustMet += 1;
        if (humanVerified) {
          verifiedMustMet += 1;
        } else if (stale) {
          staleMustKeys.push(req.key);
          remainingGapKeys.push(req.key);
        } else if (substantiated) {
          documentedMustMet += 1;
          remainingGapKeys.push(req.key);
        } else {
          unverifiedMustMet += 1;
          unverifiedMustKeys.push(req.key);
          remainingGapKeys.push(req.key);
        }
      } else if (cell.status === "PARTIAL") {
        mustPartial += 1;
        if (stale) staleMustKeys.push(req.key);
        remainingGapKeys.push(req.key);
      } else if (cell.status === "UNMET" && stale) {
        staleMustKeys.push(req.key);
        remainingGapKeys.push(req.key);
      } else if (cell.status === "UNMET" && substantiated) {
        mustUnmet += 1;
        unmetMustKeys.push(req.key);
        remainingGapKeys.push(req.key);
      } else if (cell.status === "UNMET") {
        unverifiedMustKeys.push(req.key);
        remainingGapKeys.push(req.key);
      } else {
        mustUnknown += 1;
        unknownMustKeys.push(req.key);
        remainingGapKeys.push(req.key);
      }
    } else {
      niceTotal += 1;
      if (cell.status === "MET") {
        niceMet += 1;
        if (humanVerified) verifiedNiceMet += 1;
      }
    }
  }

  const budgetEvaluation = evaluateCandidateBudgetFit(candidate.pricing, options?.budgetText, {
    pricingConflict: candidate.pricingConflict,
    plan: candidate.plan,
  });
  const substantiatedMustMet = verifiedMustMet + documentedMustMet;

  const denominator = mustTotal > 0 ? mustTotal : Math.max(1, niceTotal);
  const claimedNumerator = mustTotal > 0 ? mustMet + mustPartial * 0.5 : niceMet;
  const verifiedNumerator = mustTotal > 0 ? verifiedMustMet : verifiedNiceMet;
  const matchPercent =
    requirements.length === 0 ? 0 : Math.round((claimedNumerator / denominator) * 100);
  const verifiedPercent =
    requirements.length === 0 ? 0 : Math.round((verifiedNumerator / denominator) * 100);

  let outcome: CandidateOutcome;
  if (mustUnmet > 0 || budgetEvaluation.status === "EXCEEDS_CEILING") {
    outcome = "DEALBREAKER_FAILED";
  } else if (budgetEvaluation.status === "UNKNOWN" && mustTotal > 0 && substantiatedMustMet === mustTotal) {
    outcome = "NEEDS_VERIFICATION";
  } else if (mustTotal > 0 && verifiedMustMet === mustTotal) {
    outcome = "COMPLETE_MATCH";
  } else if (mustTotal > 0 && substantiatedMustMet === mustTotal) {
    outcome = "DOCUMENTED_MATCH";
  } else if (substantiatedMustMet > 0 || mustPartial > 0) {
    outcome = "PARTIAL_MATCH";
  } else {
    outcome = "NEEDS_VERIFICATION";
  }

  return {
    candidate,
    mustTotal,
    mustMet,
    verifiedMustMet,
    documentedMustMet,
    unverifiedMustMet,
    mustPartial,
    mustUnmet,
    mustUnknown,
    niceTotal,
    niceMet,
    verifiedCellCount,
    assessedCellCount,
    totalCellCount: requirements.length,
    isUnassessed: requirements.length > 0 && assessedCellCount === 0,
    matchPercent,
    verifiedPercent,
    budgetEvaluation,
    unmetMustKeys,
    unknownMustKeys,
    unverifiedMustKeys,
    staleMustKeys,
    remainingGapKeys,
    outcome,
  };
}

export function rankAlternativeCandidates(
  candidates: readonly AlternativeCandidate[],
  requirements: readonly MatrixRequirementRef[],
  options?: { budgetText?: string | null; description?: string | null },
): CandidateCoverageScore[] {
  const outcomePriority: Record<CandidateOutcome, number> = {
    COMPLETE_MATCH: 5,
    DOCUMENTED_MATCH: 4,
    PARTIAL_MATCH: 3,
    NEEDS_VERIFICATION: 2,
    DEALBREAKER_FAILED: 1,
  };

  return candidates
    .map((c) => scoreAlternativeCandidate(c, requirements, options))
    .sort(
      (a, b) =>
        Number(Boolean(a.candidate.rejected)) - Number(Boolean(b.candidate.rejected)) ||
        outcomePriority[b.outcome] - outcomePriority[a.outcome] ||
        b.verifiedMustMet - a.verifiedMustMet ||
        b.documentedMustMet - a.documentedMustMet ||
        a.mustUnmet - b.mustUnmet ||
        b.matchPercent - a.matchPercent ||
        b.niceMet - a.niceMet ||
        a.candidate.name.localeCompare(b.candidate.name),
    );
}

/**
 * Extracts a clean one-line budget/pricing summary from a spec description
 * (if present) so the manual comparison matrix can render a dedicated Budget
 * comparison row and evaluate hard price ceilings cleanly.
 */
export function extractBudgetFromDescription(description: string): string | null {
  const match = description.match(
    /##\s+Budget\s*(?:&|and)\s*Pricing Preference\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/i,
  );
  if (!match) return null;
  const cleaned = match[1]
    .replace(/^[-*]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || null;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "want",
  "need", "have", "make", "tool", "tools", "app", "apps", "application", "software",
  "build", "using", "without", "should", "must", "nice", "could", "would", "where",
  "when", "what", "which", "platform", "users", "user", "problem", "existing",
  "options", "option", "alternative", "alternatives", "project", "projects", "system",
  "target", "work", "working", "support", "features", "feature", "requirements", "spec",
  "clean", "fast", "smooth", "reliable", "core", "focused", "open", "edit", "editing",
  "files", "file", "fixed", "low", "cost", "free", "simple", "good", "better",
]);

/**
 * Broad umbrella tags that boost relevant matches but must not trigger a
 * catalog match by themselves without substantive task/format overlap.
 */
const UMBRELLA_CATEGORY_TAGS = new Set([
  "mobile-app",
  "web-app",
  "desktop-app",
  "software",
  "tools",
  "productivity",
  "open-source",
  "local-first",
  "self-hosted",
  "general",
  "creative-tools",
  "developer-tools",
  "privacy",
]);

function explicitFormats(text: string): string[] {
  return Array.from(text.matchAll(/(?:^|[\s([/"'])\.([a-z][a-z0-9_-]{1,24})\b/gi), m => m[1].toLowerCase());
}

function extractSalientTokens(text: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const push = (token: string) => {
    const clean = token.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, "");
    if (clean.length < 2 || STOP_WORDS.has(clean) || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  // 1. Any file extension token (e.g., .afdesign, .epub, .docx, .csv, .kicad_pcb)
  for (const m of text.matchAll(/(?:^|[\s([/])\.([a-z][a-z0-9_-]{1,12})\b/gi)) {
    if (m[1]) push(m[1]);
  }

  // 2. Technical acronyms, mixed-case ecosystem identifiers, or proper nouns inside text
  const rawTokens = text.split(/[\s,;:()[\]{}"'/?!]+/).filter(Boolean);
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i].replace(/^\.+|\.+$/g, "");
    if (tok.length < 2) continue;
    const isAllCapsAcronym = /^[A-Z][A-Z0-9]{1,7}$/.test(tok);
    const isMixedCaseId = /[a-z][A-Z]|[A-Z][a-z]+[A-Z]/.test(tok);
    const isMidSentenceProperNoun = i > 0 && /^[A-Z][a-z0-9]{2,20}$/.test(tok);
    if (isAllCapsAcronym || isMixedCaseId || isMidSentenceProperNoun) {
      push(tok);
    }
  }
  return out;
}

function tokenizeContentWords(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of text.toLowerCase().replace(/[^a-z0-9-]+/g, " ").split(/\s+/)) {
    const w = raw.replace(/^-+|-+$/g, "");
    if (w.length < 3 || STOP_WORDS.has(w) || seen.has(w)) continue;
    seen.add(w);
    out.push(w);
  }
  return out;
}

/**
 * Builds an order-invariant internal catalog search query from user-authored
 * spec fields:
 * 1. Strips generated Markdown headings/boilerplate labels.
 * 2. Reserves leading slots for file extensions and distinctive identifiers
 *    across ALL Must-Have requirements (so REQ-5 is never starved by REQ-1).
 * 3. Samples remaining requirement terms round-robin across every Must-Have
 *    before filling residual budget from title and description.
 */
export function buildInternalCatalogQuery(input: {
  title: string;
  description: string;
  requirements?: readonly RequirementDraftInput[];
}): string {
  const strippedDescription = input.description
    .replace(/^##\s+.*$/gm, " ")
    .replace(
      /-\s*\*\*(?:Platform\s*\/\s*device\s*&\s*input|Primary task|Intended users|Reviewed or tried):\*\*/gi,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();

  const reqs = [...(input.requirements ?? [])]
    .filter((r) => r.title.trim().length > 0)
    .sort((a, b) => Number(a.priority !== "MUST_HAVE") - Number(b.priority !== "MUST_HAVE") ||
      (a.title < b.title ? -1 : a.title > b.title ? 1 : 0));

  const orderedTerms: string[] = [];
  const seen = new Set<string>();
  const addTerm = (term: string) => {
    const key = term.toLowerCase().trim();
    if (!key || key.length < 2 || key.length > 48 || STOP_WORDS.has(key) || seen.has(key) || seen.has("." + key)) return;
    seen.add(key);
    orderedTerms.push(key);
  };

  // Reserve explicit formats and platform context before a long acronym list.
  // Keep the dot so the server can distinguish file extensions from ordinary words.
  const critical = reqs.filter(r => r.priority === "MUST_HAVE").map(r => r.title);
  for (const text of [...critical, input.title, ...reqs.filter(r => r.priority !== "MUST_HAVE").map(r => r.title)]) {
    for (const ext of explicitFormats(text)) addTerm("." + ext);
  }
  const platform = input.description.match(/^-\s*\*\*Platform\s*\/\s*device\s*&\s*input:\*\*[ \t]*(.+)$/im)?.[1];
  if (platform) tokenizeContentWords(platform).slice(0, 2).forEach(addTerm);
  tokenizeContentWords(input.title).slice(0, 2).forEach(addTerm);

  // Pass 1: Distinctive identifiers across all requirements and title.
  for (const tok of extractSalientTokens(input.title)) addTerm(tok);
  for (const req of reqs) {
    for (const tok of extractSalientTokens(req.title)) addTerm(tok);
  }

  // Pass 2: Round-robin distinctive words across title + every requirement (order-invariant coverage)
  const reqWordBuckets = [
    tokenizeContentWords(input.title),
    ...reqs.map((r) => tokenizeContentWords(r.title)),
  ];
  for (let round = 0; round < 3 && orderedTerms.length < 24; round++) {
    for (const bucket of reqWordBuckets) {
      const candidate = bucket[round];
      if (candidate) addTerm(candidate);
      if (orderedTerms.length >= 24) break;
    }
  }

  // Pass 3: Fill any remaining slots from clean description words
  for (const tok of extractSalientTokens(strippedDescription)) {
    if (orderedTerms.length >= 28) break;
    addTerm(tok);
  }
  for (const tok of tokenizeContentWords(strippedDescription)) {
    if (orderedTerms.length >= 28) break;
    addTerm(tok);
  }

  return orderedTerms.join(" ").slice(0, 400).trim();
}

export interface RejectedCandidateRef {
  name: string;
  reason?: string | null;
}

export function buildAlternativesResearchPrompt(input: {
  title: string;
  description: string;
  deliverable: string;
  requirements: readonly MatrixRequirementRef[];
  existingCandidateNames?: readonly string[];
  rejectedCandidates?: readonly RejectedCandidateRef[];
}): string {
  const reqLines = input.requirements.map(
    (r) => `- ${r.key} (${r.priority === "MUST_HAVE" ? "MUST" : "NICE"}): ${r.title}`,
  );
  const rejectedNames = new Set(
    (input.rejectedCandidates ?? []).map((r) => r.name.trim().toLowerCase()).filter(Boolean),
  );
  const referenceNames = (input.existingCandidateNames ?? []).filter(
    (n) => !rejectedNames.has(n.trim().toLowerCase()),
  );
  const seedHint =
    referenceNames.length > 0
      ? `Prior reference tools already tried by requester (keep as reference context and prioritize discovering NEW alternatives that meet the hardest constraints): ${referenceNames.join(", ")}.`
      : "";
  const rejectedHint =
    input.rejectedCandidates && input.rejectedCandidates.length > 0
      ? `Explicitly rejected by requester (do NOT recommend these): ${input.rejectedCandidates
          .map((r) => (r.reason?.trim() ? `${r.name} (${r.reason.trim()})` : r.name))
          .join("; ")}.`
      : "";

  return [
    "Research existing software products or open-source projects that may already satisfy the specification below.",
    "Be strictly honest and conservative:",
    "- Filter candidate products by the hardest technical, format, or platform constraints first—not superficial category similarity.",
    "- Assign exactly ONE status per criterion: MET, PARTIAL, UNMET, or UNKNOWN (never combined).",
    "- Only mark a requirement MET if official documentation or verifiable evidence confirms it for the exact target platform and edition. Also require official evidence before marking UNMET (default unfound documentation to UNKNOWN).",
    "- Mark subjective, unverified, or ambiguous requirements (such as UX quality, startup speed, or unstated AI/telemetry policies) as UNKNOWN and note what still needs hands-on testing.",
    "- Include exact official pricing (amount, currency, billing period, and required tier) separately from AI or privacy exclusions, and include a direct https:// sourceUrl for every claim when available.",
    "",
    `Title: ${input.title || "Untitled specification"}`,
    `Problem & Context: ${input.description || "(not provided)"}`,
    `Desired Deliverable: ${input.deliverable || "(not provided)"}`,
    "",
    "Requirements:",
    ...(reqLines.length > 0 ? reqLines : ["- REQ-1 (MUST): Core functionality described above"]),
    seedHint,
    rejectedHint,
    "",
    `Return ONLY valid JSON matching schema "${ALTERNATIVES_SCHEMA_VERSION}":`,
    "{",
    `  "schemaVersion": "${ALTERNATIVES_SCHEMA_VERSION}",`,
    '  "candidates": [',
    "    {",
    '      "name": "Product Name",',
    '      "url": "https://example.com",',
    '      "pricing": "Human-readable plan summary or Unknown",',
    '      "plan": { "amount": 29, "currency": "USD", "cadence": "one-time | month | year | free", "tierName": "Pro", "isCompleteTotal": true },',
    '      "summary": "1-sentence overview",',
    '      "assessments": [',
    "        {",
    '          "requirementKey": "REQ-1",',
    '          "status": "MET | PARTIAL | UNMET | UNKNOWN",',
    '          "evidence": "Brief factual justification",',
    '          "sourceUrl": "https://example.com/docs",',
    '          "uncertainty": "What still needs hands-on confirmation (or null)"',
    "        }",
    "      ]",
    "    }",
    "  ]",
    "}",
  ]
    .filter((line, idx, arr) => !(line === "" && (idx === 0 || arr[idx - 1] === "")))
    .join("\n");
}

const VALID_CELL_STATUSES = new Set<AlternativeCellStatus>([
  "MET",
  "PARTIAL",
  "UNMET",
  "UNKNOWN",
]);

function normalizeText(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

/**
 * Strictly validates and imports a `getreqs.alternatives.v1` JSON payload.
 * Imported cells always default to `DOCUMENTED` provenance so external AI
 * outputs never masquerade as `REQUESTER_CONFIRMED` or `COMMUNITY_TESTED`.
 */
export function parseAlternativesImportJson(
  rawInput: string,
  requirements: readonly MatrixRequirementRef[],
  options?: { allowDetailedExport?: boolean },
): { ok: true; candidates: AlternativeCandidate[]; warnings: string[] } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste JSON output before importing." };
  }
  if (trimmed.length > 1_048_576 || new TextEncoder().encode(trimmed).byteLength > 1_048_576) {
    return { ok: false, error: "Matrix JSON exceeds the 1 MiB import limit." };
  }
  // Keep the original provider limit. Detailed local matrix exports can include
  // eight separate passages per assessment and need a larger bounded import.
  if (trimmed.length > 64_000 && !options?.allowDetailedExport) {
    return { ok: false, error: "Imported JSON exceeds the 64 KB safety limit." };
  }

  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidateJson = fenceMatch ? fenceMatch[1].trim() : trimmed;

  let parsed: unknown;
  try {
    parsed = JSON.parse(candidateJson);
  } catch {
    return { ok: false, error: "Invalid JSON syntax. Paste the JSON object returned by your research assistant." };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Expected a JSON object with a candidates array." };
  }

  const obj = parsed as Record<string, unknown>;
  if (trimmed.length > 64_000 && (obj.schemaVersion !== ALTERNATIVES_SCHEMA_VERSION ||
      typeof obj.exportedAt !== "string" || !Array.isArray(obj.requirements))) {
    return { ok: false, error: "Only detailed matrix exports can exceed 64 KB." };
  }
  if (obj.schemaVersion !== undefined && obj.schemaVersion !== ALTERNATIVES_SCHEMA_VERSION) {
    return {
      ok: false,
      error: `Unsupported schemaVersion "${String(obj.schemaVersion)}". Expected "${ALTERNATIVES_SCHEMA_VERSION}".`,
    };
  }

  if (!Array.isArray(obj.candidates) || obj.candidates.length === 0) {
    return { ok: false, error: "JSON must include a non-empty candidates array." };
  }

  const validKeys = new Set(requirements.map((r) => r.key));
  const warnings: string[] = [];
  const candidates: AlternativeCandidate[] = [];
  const seenNames = new Set<string>();
  let preservedHandsOnCount = 0;

  for (const rawItem of obj.candidates.slice(0, 12)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    const name = normalizeText(item.name, 80);
    if (!name) continue;
    const nameKey = name.toLowerCase();
    const url = sanitizeExternalHttpsUrl(item.url);
    const dedupeKey = `${nameKey}|${extractCandidateIdentityKey(url) ?? ""}`;
    if (seenNames.has(dedupeKey)) continue;
    seenNames.add(dedupeKey);

    if (item.url && !url) {
      warnings.push(`Ignored invalid URL on candidate "${name}".`);
    }

    const assessments: AlternativeAssessment[] = [];
    const seenKeys = new Set<string>();
    if (Array.isArray(item.assessments)) {
      for (const rawCell of item.assessments) {
        if (!rawCell || typeof rawCell !== "object" || Array.isArray(rawCell)) continue;
        const cell = rawCell as Record<string, unknown>;
        const key = typeof cell.requirementKey === "string" ? cell.requirementKey.trim().toUpperCase() : "";
        if (!validKeys.has(key) || seenKeys.has(key)) continue;
        seenKeys.add(key);

        const rawStatus =
          typeof cell.status === "string" ? cell.status.trim().toUpperCase() : "UNKNOWN";
        const status: AlternativeCellStatus = VALID_CELL_STATUSES.has(
          rawStatus as AlternativeCellStatus,
        )
          ? (rawStatus as AlternativeCellStatus)
          : "UNKNOWN";

        const sourceUrl = sanitizeExternalHttpsUrl(cell.sourceUrl);
        const rawClauseEvidence = Array.isArray(cell.clauseEvidence) ? cell.clauseEvidence : [];
        const clauseEvidence: AlternativeClauseEvidenceRecord[] = [];
        for (const rawCl of rawClauseEvidence.slice(0, 8)) {
          if (!rawCl || typeof rawCl !== "object" || Array.isArray(rawCl)) continue;
          const clRec = rawCl as Record<string, unknown>;
          const clauseText = normalizeText(clRec.clause, 160);
          if (!clauseText) continue;
          const quote = normalizeText(clRec.quote, 280);
          const passageUrl = sanitizeExternalHttpsUrl(clRec.sourceUrl);
          const verdict = quote && passageUrl && (
            clRec.verdict === "PROVEN" || clRec.verdict === "DENIED" || clRec.verdict === "UNPROVEN")
              ? clRec.verdict
              : "UNPROVEN";
          clauseEvidence.push({
            clauseId: normalizeText(clRec.clauseId, 40),
            clause: clauseText,
            verdict,
            quote: verdict === "UNPROVEN" ? null : quote,
            sourceUrl: verdict === "UNPROVEN" ? null : passageUrl,
            reason: normalizeText(clRec.reason, 200),
          });
        }
        const history = cell.previousObservation as Record<string, unknown> | null;
        const notes = normalizeText(cell.handsOnNotes, 400);
        const importedHandsOnNotes = notes || normalizeText(history?.handsOnNotes, 400);
        const previousStatus = history?.status as AlternativeCellStatus;
        if (importedHandsOnNotes) preservedHandsOnCount += 1;
        assessments.push({
          requirementKey: key,
          status,
          // Imported external assessments are always treated as documented claims
          // until a human tests or confirms them; any imported hands-on note is
          // preserved as unverified history requiring explicit reconfirmation.
          source: "DOCUMENTED",
          evidence: normalizeText(cell.evidence, 400),
          ...(clauseEvidence.length > 0 ? { clauseEvidence } : {}),
          handsOnNotes: null,
          ...(importedHandsOnNotes
            ? {
                previousObservation: {
                  status: !notes && VALID_CELL_STATUSES.has(previousStatus) ? previousStatus : status,
                  handsOnNotes: importedHandsOnNotes,
                  verifiedContextKey: null,
                },
              }
            : {}),
          sourceUrl,
          uncertainty: normalizeText(cell.uncertainty, 300),
        });
      }
    }

    const parsedPlan = parseStructuredCandidatePlan(item.plan);
    const rawPricingText =
      typeof item.pricing === "string" && item.pricing.trim().length > 100
        ? "Unknown (price description too long)"
        : normalizeText(item.pricing, 100);

    candidates.push({
      id: `imported-${nameKey.replace(/[^a-z0-9]+/g, "-").slice(0, 32)}-${candidates.length + 1}`,
      name,
      kind: "EXISTING_PRODUCT",
      url,
      summary: normalizeText(item.summary, 280),
      // Never compare a truncated prefix that might omit a required tier or fee.
      pricing: parsedPlan ? formatStructuredPlan(parsedPlan) : item.plan != null ? "Unknown (invalid plan)" : rawPricingText,
      planSourceUrl: parsedPlan ? sanitizeExternalHttpsUrl(item.planSourceUrl) : null,
      plan: parsedPlan,
      pricingSource: "DOCUMENTED",
      pricingConflict: null,
      assessments,
    });
  }

  if (candidates.length === 0) {
    return { ok: false, error: "No valid candidates were found in the imported JSON." };
  }

  if (preservedHandsOnCount > 0) {
    warnings.push(
      "Imported hands-on notes were preserved as unverified history and require explicit reconfirmation.",
    );
  }

  if (obj.candidates.length > 12) {
    warnings.push("Imported the first 12 candidates (maximum per matrix).");
  }

  return { ok: true, candidates, warnings };
}

export interface InternalDiscoveryProject {
  slug: string;
  title: string;
  description: string;
  status: string;
  tags: readonly string[];
  voteCount: number;
  requirementCount: number;
  acceptedSolution: {
    summary: string;
    deliverableUrl: string | null;
    repositoryUrl: string | null;
    authorLabel: string;
  } | null;
}

export interface InternalDiscoveryMatch extends InternalDiscoveryProject {
  score: number;
  matchedTerms: string[];
}

export function extractDiscoveryTerms(query: string, tags: readonly string[] = []): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (w: string) => {
    const clean = w.toLowerCase().replace(/^-+|-+$/g, "");
    if (clean.length < 2 || STOP_WORDS.has(clean) || seen.has(clean)) return;
    if (clean.length === 2 && !/^[a-z0-9]{2}$/.test(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  // Prioritize file extensions and salient identifiers first before sequential words.
  for (const ext of explicitFormats(query)) {
    if (out.length >= 16) break;
    push(ext);
  }
  for (const tok of extractSalientTokens(query)) {
    if (out.length >= 16) break;
    push(tok);
  }
  for (const tok of tokenizeContentWords(query)) {
    if (out.length >= 16) break;
    push(tok);
  }
  for (const tag of tags) {
    if (out.length >= 16) break;
    const clean = tag.toLowerCase().trim();
    if (clean.length >= 3 && !STOP_WORDS.has(clean) && !UMBRELLA_CATEGORY_TAGS.has(clean)) {
      push(clean);
    }
  }
  return out.slice(0, 16);
}

/**
 * Pure relevance scorer over public GetReqs projects & accepted solutions.
 * Treats broad umbrella category tags (e.g., #mobile-app, #web-app) as
 * secondary boosts only—requiring substantive task/format overlap before
 * surfacing a candidate or applying the accepted-solution bonus.
 */
export function matchInternalDiscoveryProjects(
  projects: readonly InternalDiscoveryProject[],
  query: string,
  tags: readonly string[] = [],
  limit = 6,
): InternalDiscoveryMatch[] {
  const terms = extractDiscoveryTerms(query, tags);
  const formats = new Set(explicitFormats(query));
  const tagSet = new Set(tags.map((t) => t.toLowerCase().trim()).filter(Boolean));
  if (terms.length === 0 && tagSet.size === 0) return [];

  const matches: InternalDiscoveryMatch[] = [];
  for (const project of projects) {
    const titleLower = project.title.toLowerCase();
    const descLower = project.description.toLowerCase();
    const projectTags = project.tags.map((t) => t.toLowerCase());
    const solLower = project.acceptedSolution?.summary.toLowerCase() ?? "";

    let score = 0;
    let substantiveScore = 0;
    let substantiveHits = 0;
    // Count distinct words, including the parts of hyphenated terms. A substring
    // (e.g. "pen" in "open") must not supply the second match.
    const words = (value: string) =>
      new Set(
        value
          .split(/[^a-z0-9_-]+/)
          .flatMap((w) => (w.includes("-") ? [w, ...w.split("-")] : [w])),
      );
    const titleWords = words(titleLower);
    const detailWords = words(descLower + " " + solLower);
    const matchedTerms: string[] = [];

    for (const t of tagSet) {
      if (projectTags.includes(t)) {
        const isUmbrella = UMBRELLA_CATEGORY_TAGS.has(t);
        score += isUmbrella ? 2 : 5;
        if (!isUmbrella) {
          substantiveScore += 5;
          substantiveHits += 1;
        }
        matchedTerms.push(`#${t}`);
      }
    }
    for (const term of terms) {
      let hit = false;
      const isUmbrella = UMBRELLA_CATEGORY_TAGS.has(term);
      if (projectTags.includes(term)) {
        const pts = isUmbrella ? 1 : 4;
        score += pts;
        if (!isUmbrella) substantiveScore += pts;
        hit = true;
      }
      if (titleWords.has(term)) {
        score += 3;
        if (!isUmbrella) substantiveScore += formats.has(term) ? 4 : 3;
        hit = true;
      }
      if (detailWords.has(term)) {
        const formatLead = formats.has(term);
        score += formatLead ? 2 : 1;
        if (!isUmbrella) substantiveScore += formatLead ? 4 : 1;
        hit = true;
      }
      if (hit) {
        if (!isUmbrella) substantiveHits += 1;
        if (!matchedTerms.includes(term)) matchedTerms.push(term);
      }
    }

    // Require genuine task/format overlap beyond a single broad umbrella category tag.
    const hasMeaningfulOverlap =
      substantiveHits >= 2 ||
      substantiveScore >= 4 ||
      (substantiveHits === 1 &&
        terms.length === 1 &&
        (titleWords.has(terms[0]) || projectTags.includes(terms[0])));
    if (hasMeaningfulOverlap) {
      if (project.status === "ACCEPTED" && project.acceptedSolution) {
        score += 2;
      }
      matches.push({ ...project, score, matchedTerms: matchedTerms.slice(0, 5) });
    }
  }

  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.voteCount - a.voteCount ||
        a.title.localeCompare(b.title),
    )
    .slice(0, limit);
}

// REQ numbers describe positions in one revision. Never carry evidence across
// a changed criterion or guess which of two indistinguishable rows it covered.
export function remapAssessments(
  assessments: AlternativeAssessment[],
  before: readonly RequirementDraftInput[],
  after: readonly RequirementDraftInput[],
): AlternativeAssessment[] {
  const identity = (r: RequirementDraftInput) => JSON.stringify([r.title.trim(), r.details?.trim() ?? ""]);
  const previous = before.filter(r => r.title.trim()).map(identity);
  const current = after.filter(r => r.title.trim()).map(identity);
  if (JSON.stringify(previous) === JSON.stringify(current)) return assessments;
  return assessments.flatMap(cell => {
    const key = previous[Number(cell.requirementKey.slice(4)) - 1];
    const index = current.indexOf(key);
    if (index < 0 || previous.indexOf(key) !== previous.lastIndexOf(key) || index !== current.lastIndexOf(key)) return [];
    return [{ ...cell, requirementKey: "REQ-" + (index + 1) }];
  });
}

export function mergeResearchCandidates(existing: AlternativeCandidate[], incoming: AlternativeCandidate[]) {
  const result = existing.slice();
  for (const next of incoming) {
    const nextName = next.name.trim().toLowerCase();
    const nextIdentity = extractCandidateIdentityKey(next.url);
    const sameNameIndices = result
      .map((item, idx) => (item.name.trim().toLowerCase() === nextName ? idx : -1))
      .filter((idx) => idx >= 0);

    // If an incoming import omits its URL while multiple same-name candidates
    // already exist from different domains, never guess which one to overwrite.
    const ambiguousUrlLess = !nextIdentity && sameNameIndices.length > 1;
    const compatibleIndex = ambiguousUrlLess
      ? -1
      : sameNameIndices.find((idx) => areCandidateIdentitiesCompatible(result[idx].url, next.url)) ?? -1;

    if (compatibleIndex < 0) {
      const sameNameDifferentVendor = sameNameIndices.length > 0 ? result[sameNameIndices[0]] : null;
      let id = next.id;
      while (result.some((item) => item.id === id)) id += "-new";
      const existingIdentity = sameNameDifferentVendor
        ? extractCandidateIdentityKey(sameNameDifferentVendor.url)
        : null;
      result.push({
        ...next,
        id,
        pricingSource: next.pricingSource ?? (next.pricing ? "DOCUMENTED" : undefined),
        pricingConflict: null,
        identityNote: ambiguousUrlLess
          ? `Kept separate because multiple "${next.name}" candidates already exist and this import omitted a website URL.`
          : sameNameDifferentVendor
            ? `Kept separate from existing "${sameNameDifferentVendor.name}" (${existingIdentity ?? "other source"}) because domain/store identity differs (${nextIdentity ?? "new source"}).`
            : (next.identityNote ?? null),
      });
      continue;
    }
    const current = result[compatibleIndex];
    const cells = new Map(current.assessments.map((cell) => [cell.requirementKey, cell]));
    for (const cell of next.assessments) {
      const prior = cells.get(cell.requirementKey);
      if (!prior || prior.source === "DOCUMENTED") {
        cells.set(cell.requirementKey, prior?.previousObservation && !cell.previousObservation
          ? { ...cell, previousObservation: prior.previousObservation } : cell);
      }
    }

    // Reconcile pricing cleanly:
    // - Missing incoming price preserves existing price.
    // - A newer documented import supersedes an earlier documented price (fixing stale-price lock-in).
    // - A manually confirmed price is preserved and flagged with a visible conflict for resolution.
    let mergedPricing = current.pricing;
    let mergedPlan = current.plan ?? null;
    let planSourceUrl = current.planSourceUrl ?? null;
    let conflictPlan = current.pricingConflictPlan ?? null;
    let conflictSource = current.pricingConflictSourceUrl ?? null;
    let mergedPricingSource = current.pricingSource;
    let mergedPricingConflict = current.pricingConflict ?? null;
    const incomingPrice = next.pricing?.trim() || (next.plan ? formatStructuredPlan(next.plan) : null);
    const currentPrice = current.pricing?.trim() || null;
    if (incomingPrice) {
      if (!currentPrice || current.pricingSource !== "MANUAL") {
        mergedPricing = incomingPrice;
        mergedPlan = next.plan ?? null;
        planSourceUrl = next.planSourceUrl ?? null;
        mergedPricingSource = next.pricingSource ?? "DOCUMENTED";
        mergedPricingConflict = null;
      } else if (incomingPrice.toLowerCase() !== currentPrice.toLowerCase()) {
        mergedPricingConflict = incomingPrice;
        conflictPlan = next.plan ?? null;
        conflictSource = next.planSourceUrl ?? null;
      } else {
        mergedPricingConflict = null;
      }
    }

    result[compatibleIndex] = {
      ...current,
      url: current.url ?? next.url,
      pricing: mergedPricing,
      plan: mergedPlan,
      planSourceUrl,
      pricingConflictPlan: mergedPricingConflict ? conflictPlan : null,
      pricingConflictSourceUrl: mergedPricingConflict ? conflictSource : null,
      pricingSource: mergedPricingSource,
      pricingConflict: mergedPricingConflict,
      summary: next.summary ?? current.summary,
      assessments: [...cells.values()],
    };
  }
  return result;
}

export interface MatrixExportInput {
  title: string;
  requirements: readonly MatrixRequirementRef[];
  ranked: readonly CandidateCoverageScore[];
  exportedAt?: string;
}

function escapeCsvCell(raw: string | null | undefined): string {
  const text = String(raw ?? "").replace(/\r\n/g, "\n");
  const safe = /^(?:[\t\r\n]|[\s\u0000-\u001f\u200b]*[=+\-@＝＋－＠])/.test(text) ? `'${text}` : text;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * Formats the current Existing Solutions Coverage Matrix as a clean,
 * shareable plain-text / Markdown summary for pasting into issues or notes.
 */
export function formatMatrixSummaryText(input: MatrixExportInput): string {
  const title = input.title.trim() || "Untitled Specification";
  const lines: string[] = [`# Existing Solutions Coverage Matrix: ${title}`, ""];

  if (input.ranked.length === 0) {
    lines.push("No candidates evaluated yet.");
    return lines.join("\n");
  }

  for (const [index, entry] of input.ranked.entries()) {
    const { candidate } = entry;
    const substantiated = entry.verifiedMustMet + entry.documentedMustMet;
    const headerParts = [`${index + 1}. ${candidate.name}`];
    if (candidate.url) headerParts.push(`(${candidate.url})`);
    if (candidate.rejected) headerParts.push("[REJECTED]");
    lines.push(headerParts.join(" "));

    const metaParts: string[] = [
      `Must-Haves: ${substantiated}/${entry.mustTotal} substantiated (${entry.verifiedMustMet} verified, ${entry.mustPartial} partial, ${entry.mustUnmet} unmet, ${entry.mustUnknown} unknown)`,
    ];
    if (candidate.pricing) metaParts.push(`Pricing: ${candidate.pricing}`);
    if (candidate.rejected && candidate.rejectionReason) {
      metaParts.push(`Rejection reason: ${candidate.rejectionReason}`);
    }
    lines.push(`   ${metaParts.join(" | ")}`);

    for (const req of input.requirements) {
      const cell = getCandidateCell(candidate, req.key);
      const tag = req.priority === "MUST_HAVE" ? "MUST" : "NICE";
      const primary = cell.handsOnNotes?.trim() || cell.evidence?.trim() || "";
      const caveat = cell.uncertainty?.trim() || "";
      const detail =
        primary && caveat && primary.toLowerCase() !== caveat.toLowerCase()
          ? `${primary} (Caveat: ${caveat})`
          : primary || caveat;
      const allUrls = Array.from(
        new Set(
          [
            cell.sourceUrl,
            ...(cell.clauseEvidence ?? []).map((cl) => cl.sourceUrl),
          ].filter((u): u is string => Boolean(u)),
        ),
      );
      const urlSuffix = allUrls.length > 0 ? ` ${allUrls.map((u) => `[${u}]`).join(" ")}` : "";
      lines.push(
        `   - ${req.key} (${tag}) ${req.title}: ${cell.status} (${cell.source})${detail ? ` — ${detail}` : ""}${urlSuffix}`,
      );
    }
    lines.push("");
  }

  return lines.join("\n").trimEnd();
}

/**
 * Produces a portable JSON export preserving the `getreqs.alternatives.v1`
 * import contract alongside requirement references and computed scores.
 */
export function buildMatrixExportJson(input: MatrixExportInput) {
  return {
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    specTitle: input.title.trim() || "Untitled Specification",
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    requirements: input.requirements.map((r) => ({
      key: r.key,
      priority: r.priority,
      title: r.title,
    })),
    candidates: input.ranked.map((entry) => ({
      name: entry.candidate.name,
      kind: entry.candidate.kind,
      url: entry.candidate.url,
      pricing: entry.candidate.pricing,
      plan: entry.candidate.plan ?? null,
      planSourceUrl: entry.candidate.planSourceUrl ?? null,
      summary: entry.candidate.summary,
      rejected: Boolean(entry.candidate.rejected),
      rejectionReason: entry.candidate.rejectionReason ?? null,
      score: {
        outcome: entry.outcome,
        mustTotal: entry.mustTotal,
        verifiedMustMet: entry.verifiedMustMet,
        documentedMustMet: entry.documentedMustMet,
        mustPartial: entry.mustPartial,
        mustUnmet: entry.mustUnmet,
        mustUnknown: entry.mustUnknown,
        budgetStatus: entry.budgetEvaluation.status,
      },
      assessments: input.requirements.map((req) => {
        const cell = getCandidateCell(entry.candidate, req.key);
        return {
          requirementKey: req.key,
          status: cell.status,
          source: cell.source,
          evidence: cell.evidence,
          handsOnNotes: cell.handsOnNotes ?? null,
          ...(!cell.handsOnNotes && cell.previousObservation ? {
            previousObservation: {
              status: cell.previousObservation.status,
              handsOnNotes: cell.previousObservation.handsOnNotes,
            },
          } : {}),
          sourceUrl: cell.sourceUrl,
          uncertainty: cell.uncertainty,
          ...(cell.clauseEvidence?.length ? { clauseEvidence: cell.clauseEvidence } : {}),
        };
      }),
    })),
  };
}

/**
 * Formats per-clause / per-passage evidence rows as an RFC-4180 CSV with
 * spreadsheet formula-injection protection so multi-page evidence and
 * missing obligations are preserved without truncation.
 */
export function formatMatrixPassagesCsv(input: Omit<MatrixExportInput, "title" | "exportedAt">): string {
  const headers = [
    "Candidate",
    "Candidate URL",
    "Requirement Key",
    "Requirement",
    "Cell Status",
    "Clause ID",
    "Clause",
    "Clause Verdict",
    "Verbatim Quote",
    "Passage URL",
    "Reason / Caveat",
  ];
  const rows: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const entry of input.ranked) {
    const { candidate } = entry;
    for (const req of input.requirements) {
      const cell = getCandidateCell(candidate, req.key);
      if (cell.clauseEvidence && cell.clauseEvidence.length > 0) {
        for (const cl of cell.clauseEvidence) {
          rows.push(
            [
              candidate.name,
              candidate.url ?? "",
              req.key,
              req.title,
              cell.status,
              cl.clauseId ?? "",
              cl.clause,
              cl.verdict,
              cl.quote ?? "",
              cl.sourceUrl ?? "",
              cl.reason ?? "",
            ]
              .map(escapeCsvCell)
              .join(","),
          );
        }
      } else {
        rows.push(
          [
            candidate.name,
            candidate.url ?? "",
            req.key,
            req.title,
            cell.status,
            "",
            req.title,
            "",
            "",
            "",
            cell.uncertainty || "No clause-level audit available.",
          ]
            .map(escapeCsvCell)
            .join(","),
        );
      }
    }
  }
  return rows.join("\r\n");
}

/**
 * Formats the Existing Solutions Coverage Matrix as an RFC-4180 CSV with
 * spreadsheet formula-injection protection.
 */
export function formatMatrixExportCsv(input: Omit<MatrixExportInput, "title" | "exportedAt">): string {
  const headers = [
    "Candidate",
    "Candidate URL",
    "Pricing",
    "Rejected",
    "Requirement Key",
    "Priority",
    "Requirement",
    "Status",
    "Provenance",
    "Evidence",
    "Hands-On Notes",
    "Source URL",
    "Uncertainty",
  ];
  const rows: string[] = [headers.map(escapeCsvCell).join(",")];
  for (const entry of input.ranked) {
    const { candidate } = entry;
    for (const req of input.requirements) {
      const cell = getCandidateCell(candidate, req.key);
      rows.push(
        [
          candidate.name,
          candidate.url ?? "",
          candidate.pricing ?? "",
          candidate.rejected ? "Yes" : "No",
          req.key,
          req.priority,
          req.title,
          cell.status,
          cell.source,
          cell.evidence ?? "",
          cell.handsOnNotes ?? "",
          cell.sourceUrl ?? "",
          cell.uncertainty ?? "",
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  }
  return rows.join("\r\n");
}
