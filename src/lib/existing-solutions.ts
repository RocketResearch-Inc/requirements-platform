/**
 * Pure Existing Solution Discovery & Requirements Coverage Matrix engine.
 *
 * Supports:
 * 1. Dynamic scoring & ranking of existing software candidates against the
 *    current spec's Must-Have / Nice-to-Have requirements.
 * 2. Clickable cell evidence with explicit provenance (`DOCUMENTED`,
 *    `COMMUNITY_TESTED`, `REQUESTER_CONFIRMED`) and uncertainty notes.
 * 3. Zero-cost BYO-AI research prompt generation + strict, XSS-safe JSON
 *    import (`getreqs.alternatives.v1`) so users can run external web research
 *    on their own AI subscription and visualize/edit the matrix at $0 cost.
 * 4. Internal GetReqs public catalog matching helpers.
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

export interface AlternativeAssessment {
  requirementKey: string;
  status: AlternativeCellStatus;
  source: AlternativeEvidenceSource;
  evidence: string | null;
  sourceUrl: string | null;
  uncertainty: string | null;
}

export interface AlternativeCandidate {
  id: string;
  name: string;
  kind: AlternativeCandidateKind;
  url: string | null;
  summary: string | null;
  pricing: string | null;
  rejected?: boolean;
  rejectionReason?: string | null;
  assessments: AlternativeAssessment[];
}

export type CandidateOutcome =
  | "COMPLETE_MATCH"
  | "PARTIAL_MATCH"
  | "DEALBREAKER_FAILED"
  | "NEEDS_VERIFICATION";

export interface CandidateCoverageScore {
  candidate: AlternativeCandidate;
  mustTotal: number;
  mustMet: number;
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
  unmetMustKeys: string[];
  unknownMustKeys: string[];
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

export function scoreAlternativeCandidate(
  candidate: AlternativeCandidate,
  requirements: readonly MatrixRequirementRef[],
): CandidateCoverageScore {
  let mustTotal = 0;
  let mustMet = 0;
  let mustPartial = 0;
  let mustUnmet = 0;
  let mustUnknown = 0;
  let niceTotal = 0;
  let niceMet = 0;
  let verifiedCellCount = 0;
  let assessedCellCount = 0;

  const unmetMustKeys: string[] = [];
  const unknownMustKeys: string[] = [];
  const remainingGapKeys: string[] = [];

  for (const req of requirements) {
    const cell = getCandidateCell(candidate, req.key);
    if (cell.status !== "UNKNOWN") {
      assessedCellCount += 1;
    }
    if (cell.source === "REQUESTER_CONFIRMED" || cell.source === "COMMUNITY_TESTED") {
      verifiedCellCount += 1;
    }

    if (req.priority === "MUST_HAVE") {
      mustTotal += 1;
      if (cell.status === "MET") {
        mustMet += 1;
      } else if (cell.status === "PARTIAL") {
        mustPartial += 1;
        remainingGapKeys.push(req.key);
      } else if (cell.status === "UNMET") {
        mustUnmet += 1;
        unmetMustKeys.push(req.key);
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
      }
    }
  }

  const denominator = mustTotal > 0 ? mustTotal : Math.max(1, niceTotal);
  const numerator =
    mustTotal > 0 ? mustMet + mustPartial * 0.5 : niceMet;
  const matchPercent =
    requirements.length === 0 ? 0 : Math.round((numerator / denominator) * 100);

  let outcome: CandidateOutcome;
  if (mustTotal > 0 && mustMet === mustTotal) {
    outcome = "COMPLETE_MATCH";
  } else if (mustUnmet > 0) {
    outcome = "DEALBREAKER_FAILED";
  } else if (mustMet > 0 || mustPartial > 0) {
    outcome = "PARTIAL_MATCH";
  } else {
    outcome = "NEEDS_VERIFICATION";
  }

  return {
    candidate,
    mustTotal,
    mustMet,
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
    unmetMustKeys,
    unknownMustKeys,
    remainingGapKeys,
    outcome,
  };
}

export function rankAlternativeCandidates(
  candidates: readonly AlternativeCandidate[],
  requirements: readonly MatrixRequirementRef[],
): CandidateCoverageScore[] {
  const outcomePriority: Record<CandidateOutcome, number> = {
    COMPLETE_MATCH: 4,
    PARTIAL_MATCH: 3,
    NEEDS_VERIFICATION: 2,
    DEALBREAKER_FAILED: 1,
  };

  return candidates
    .map((c) => scoreAlternativeCandidate(c, requirements))
    .sort(
      (a, b) =>
        Number(Boolean(a.candidate.rejected)) - Number(Boolean(b.candidate.rejected)) ||
        outcomePriority[b.outcome] - outcomePriority[a.outcome] ||
        b.mustMet - a.mustMet ||
        a.mustUnmet - b.mustUnmet ||
        b.matchPercent - a.matchPercent ||
        b.niceMet - a.niceMet ||
        a.candidate.name.localeCompare(b.candidate.name),
    );
}

/**
 * Extracts a clean one-line budget/pricing summary from a spec description
 * (if present) so the manual comparison matrix can render a dedicated Budget
 * comparison row without forcing a flexible target into a hard dealbreaker.
 */
export function extractBudgetFromDescription(description: string): string | null {
  const match = description.match(/##\s+Budget\s*(?:&|and)\s*Pricing Preference\s*\r?\n([\s\S]*?)(?=\r?\n##\s+|$)/i);
  if (!match) return null;
  const cleaned = match[1]
    .replace(/^[-*]\s*/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned.slice(0, 220) : null;
}

/**
 * Builds a clean internal catalog search query from user-authored spec fields,
 * stripping generated Markdown headings/labels and pulling in task/format terms
 * from requirement titles so generic headings (like "Platform") never pollute results.
 */
export function buildInternalCatalogQuery(input: {
  title: string;
  description: string;
  requirements?: readonly RequirementDraftInput[];
}): string {
  const strippedDescription = input.description
    .replace(/^##\s+.*$/gm, " ")
    .replace(/-\s*\*\*(?:Platform\s*\/\s*device\s*&\s*input|Primary task|Intended users|Reviewed or tried):\*\*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  const reqSummary = (input.requirements ?? [])
    .slice(0, 6)
    .map((r) => r.title.trim())
    .filter(Boolean)
    .join(" ");
  return [input.title.trim(), reqSummary, strippedDescription.slice(0, 140)]
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

export function buildAlternativesResearchPrompt(input: {
  title: string;
  description: string;
  deliverable: string;
  requirements: readonly MatrixRequirementRef[];
  existingCandidateNames?: readonly string[];
}): string {
  const reqLines = input.requirements.map(
    (r) => `- ${r.key} (${r.priority === "MUST_HAVE" ? "MUST" : "NICE"}): ${r.title}`,
  );
  const seedHint =
    input.existingCandidateNames && input.existingCandidateNames.length > 0
      ? `\nThe requester already mentioned or tried these tools (keep them as reference context and prioritize discovering NEW alternatives that meet the hardest constraints): ${input.existingCandidateNames.join(", ")}.\n`
      : "";

  return [
    "Research existing software products or open-source projects that may already satisfy the specification below.",
    "Be strictly honest and conservative:",
    "- Filter candidate products by the hardest technical, format, or platform constraints first—not superficial category similarity.",
    "- Assign exactly ONE status per criterion: MET, PARTIAL, UNMET, or UNKNOWN (never combined).",
    "- Only mark a requirement MET if official documentation or verifiable evidence confirms it for the target platform and edition.",
    "- Mark subjective, unverified, or ambiguous requirements (such as UX quality, startup speed, or unstated AI/telemetry policies) as UNKNOWN and note what still needs hands-on testing.",
    "- Compare pricing/plan fit separately from AI or privacy exclusions, and include a direct https:// sourceUrl for every claim when available.",
    "",
    `Title: ${input.title || "Untitled specification"}`,
    `Problem & Context: ${input.description || "(not provided)"}`,
    `Desired Deliverable: ${input.deliverable || "(not provided)"}`,
    "",
    "Requirements:",
    ...(reqLines.length > 0 ? reqLines : ["- REQ-1 (MUST): Core functionality described above"]),
    seedHint.trim(),
    "",
    `Return ONLY valid JSON matching schema "${ALTERNATIVES_SCHEMA_VERSION}":`,
    "{",
    `  "schemaVersion": "${ALTERNATIVES_SCHEMA_VERSION}",`,
    '  "candidates": [',
    "    {",
    '      "name": "Product Name",',
    '      "url": "https://example.com",',
    '      "pricing": "One-time $29 / Open-source / Subscription",',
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
    .filter((line, idx, arr) => !(line === "" && arr[idx - 1] === ""))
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
): { ok: true; candidates: AlternativeCandidate[]; warnings: string[] } | { ok: false; error: string } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste JSON output before importing." };
  }
  if (trimmed.length > 64_000) {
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

  for (const rawItem of obj.candidates.slice(0, 12)) {
    if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) continue;
    const item = rawItem as Record<string, unknown>;
    const name = normalizeText(item.name, 80);
    if (!name) continue;
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) continue;
    seenNames.add(nameKey);

    const url = sanitizeExternalHttpsUrl(item.url);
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
        assessments.push({
          requirementKey: key,
          status,
          // Imported external assessments are always treated as unverified documented claims
          // until a human tests or confirms them.
          source: "DOCUMENTED",
          evidence: normalizeText(cell.evidence, 400),
          sourceUrl,
          uncertainty: normalizeText(cell.uncertainty, 300),
        });
      }
    }

    candidates.push({
      id: `imported-${nameKey.replace(/[^a-z0-9]+/g, "-").slice(0, 32)}-${candidates.length + 1}`,
      name,
      kind: "EXISTING_PRODUCT",
      url,
      summary: normalizeText(item.summary, 280),
      pricing: normalizeText(item.pricing, 100),
      assessments,
    });
  }

  if (candidates.length === 0) {
    return { ok: false, error: "No valid candidates were found in the imported JSON." };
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

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "want",
  "need", "have", "make", "tool", "tools", "app", "apps", "application", "software",
  "build", "using", "without", "should", "must", "nice", "could", "would", "where",
  "when", "what", "which", "platform", "users", "user", "problem", "existing",
  "options", "option", "alternative", "alternatives", "project", "projects", "system",
  "target", "work", "working", "support", "features", "feature", "requirements", "spec",
]);

export function extractDiscoveryTerms(query: string, tags: readonly string[] = []): string[] {
  const words = `${query} ${tags.join(" ")}`
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  return Array.from(new Set(words)).slice(0, 16);
}

/**
 * Pure relevance scorer over public GetReqs projects & accepted solutions.
 * Requires meaningful overlap (at least 2 matched terms or a strong tag/title
 * match) before surfacing a candidate or applying the accepted-solution bonus.
 */
export function matchInternalDiscoveryProjects(
  projects: readonly InternalDiscoveryProject[],
  query: string,
  tags: readonly string[] = [],
  limit = 6,
): InternalDiscoveryMatch[] {
  const terms = extractDiscoveryTerms(query, tags);
  const tagSet = new Set(tags.map((t) => t.toLowerCase().trim()).filter(Boolean));
  if (terms.length === 0 && tagSet.size === 0) return [];

  const matches: InternalDiscoveryMatch[] = [];
  for (const project of projects) {
    const titleLower = project.title.toLowerCase();
    const descLower = project.description.toLowerCase();
    const projectTags = project.tags.map((t) => t.toLowerCase());
    const solLower = project.acceptedSolution?.summary.toLowerCase() ?? "";

    let score = 0;
    // Count distinct words, including the parts of hyphenated terms. A substring
    // (e.g. "pen" in "open") must not supply the second match.
    const words = (value: string) => new Set(value.split(/[^a-z0-9-]+/).flatMap(w =>
      w.includes("-") ? [w, ...w.split("-")] : [w],
    ));
    const titleWords = words(titleLower);
    const detailWords = words(descLower + " " + solLower);
    const matchedTerms: string[] = [];

    for (const t of tagSet) {
      if (projectTags.includes(t)) {
        score += 5;
        matchedTerms.push(`#${t}`);
      }
    }
    for (const term of terms) {
      let hit = false;
      if (projectTags.includes(term)) {
        score += 4;
        hit = true;
      }
      if (titleWords.has(term)) {
        score += 3;
        hit = true;
      }
      if (detailWords.has(term)) {
        score += 1;
        hit = true;
      }
      if (hit && !matchedTerms.includes(term)) {
        matchedTerms.push(term);
      }
    }

    // Require meaningful relevance (avoid single weak description-word coincidences).
    const hasMeaningfulOverlap =
      matchedTerms.length >= 2 || score >= 5 ||
      (terms.length === 1 && (titleWords.has(terms[0]) || projectTags.includes(terms[0])));
    if (hasMeaningfulOverlap) {
      // Slight boost for specs that already have a verified accepted solution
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
    const index = result.findIndex(item => item.name.trim().toLowerCase() === next.name.trim().toLowerCase());
    if (index < 0) {
      let id = next.id;
      while (result.some(item => item.id === id)) id += "-new";
      result.push({ ...next, id });
      continue;
    }
    const current = result[index];
    const cells = new Map(current.assessments.map(cell => [cell.requirementKey, cell]));
    for (const cell of next.assessments) {
      const prior = cells.get(cell.requirementKey);
      if (!prior || prior.source === "DOCUMENTED") cells.set(cell.requirementKey, cell);
    }
    result[index] = { ...current, url: current.url ?? next.url, pricing: current.pricing ?? next.pricing,
      summary: current.summary ?? next.summary, assessments: [...cells.values()] };
  }
  return result;
}
