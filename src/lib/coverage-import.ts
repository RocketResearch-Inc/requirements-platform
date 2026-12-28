/**
 * Pure, browser-safe parser for optional JSON coverage reports
 * (e.g., exported from Intention Ally, coding agents, or CI test scripts).
 *
 * Never submits anything automatically — returns structured updates that the
 * builder reviews and edits inside SolutionProposalForm before submitting.
 */

import { formatRequirementKey } from "./spec-markdown.ts";
import type { RequirementCoverageStatus } from "./validation.ts";

export interface CoverageTargetRequirement {
  id: string;
  title: string;
}

export interface ImportedCoverageUpdate {
  status: RequirementCoverageStatus;
  notes: string;
}

export interface CoverageImportSuccess {
  ok: true;
  matchedCount: number;
  totalCount: number;
  unmatchedEntries: string[];
  updates: Record<string, ImportedCoverageUpdate>;
  suggestedSummary?: string;
  suggestedApproach?: string;
}

export interface CoverageImportFailure {
  ok: false;
  error: string;
}

export type CoverageImportResult = CoverageImportSuccess | CoverageImportFailure;

const MAX_IMPORT_CHARS = 64 * 1024;
const MAX_NOTE_CHARS = 400;

function normalizeTitle(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

function normalizeStatus(raw: unknown): RequirementCoverageStatus | null {
  if (typeof raw !== "string") return null;
  const token = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (token === "MET" || token === "PASS" || token === "PASSED" || token === "SATISFIED" || token === "COMPLETE" || token === "DONE") {
    return "MET";
  }
  if (token === "PARTIAL" || token === "PARTIALLY_MET" || token === "IN_PROGRESS" || token === "WARN") {
    return "PARTIAL";
  }
  if (token === "PROPOSED" || token === "PLANNED" || token === "PENDING" || token === "TODO" || token === "UNMET" || token === "FAIL" || token === "FAILED") {
    return "PROPOSED";
  }
  return null;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\0/g, "").trim().slice(0, maxLen);
}

export function buildCoverageTemplateJson(requirements: readonly CoverageTargetRequirement[]): string {
  return JSON.stringify(
    {
      schemaVersion: "getreqs.coverage.v1",
      responses: requirements.map((req, index) => ({
        requirement: formatRequirementKey(index),
        title: req.title,
        requirementItemId: req.id,
        status: "PROPOSED",
        notes: "",
      })),
    },
    null,
    2,
  );
}

export function parseCoverageReportJson(
  rawText: string,
  requirements: readonly CoverageTargetRequirement[],
): CoverageImportResult {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: false, error: "Paste a coverage JSON payload or load a .json file first." };
  }
  if (trimmed.length > MAX_IMPORT_CHARS) {
    return { ok: false, error: "Coverage JSON is too large (max 64 KB)." };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: "Invalid JSON syntax. Check for missing quotes or trailing commas." };
  }

  let entries: unknown[] | null = null;
  let suggestedSummary: string | undefined;
  let suggestedApproach: string | undefined;

  if (Array.isArray(parsed)) {
    entries = parsed;
  } else if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    if ("schemaVersion" in obj && obj.schemaVersion !== "getreqs.coverage.v1") {
      return { ok: false, error: "Use a getreqs.coverage.v1 report, not a spec or a different schema." };
    }
    if (Array.isArray(obj.responses)) entries = obj.responses;
    else if (Array.isArray(obj.coverage)) entries = obj.coverage;
    else if (Array.isArray(obj.requirements)) entries = obj.requirements;

    const sum = cleanText(obj.summary, 4000);
    if (sum.length >= 10) suggestedSummary = sum;
    const app = cleanText(obj.approach, 4000);
    if (app.length >= 4) suggestedApproach = app;
  }

  if (!entries || entries.length === 0) {
    return {
      ok: false,
      error: 'Expected a JSON array or an object with a non-empty "responses" or "coverage" array.',
    };
  }

  const byId = new Map<string, string>();
  const byKey = new Map<string, string>();
  const byTitle = new Map<string, string | null>();

  requirements.forEach((req, idx) => {
    byId.set(req.id, req.id);
    byKey.set(formatRequirementKey(idx).toUpperCase(), req.id);
    byKey.set(String(idx + 1), req.id);
    const title = normalizeTitle(req.title);
    byTitle.set(title, byTitle.has(title) ? null : req.id);
  });

  const updates: Record<string, ImportedCoverageUpdate> = {};
  const unmatchedEntries: string[] = [];

  for (const item of entries) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;

    const idCandidate = typeof row.requirementItemId === "string"
      ? row.requirementItemId.trim()
      : typeof row.id === "string"
        ? row.id.trim()
        : "";
    const keyCandidate = typeof row.requirement === "string"
      ? row.requirement.trim()
      : typeof row.key === "string"
        ? row.key.trim()
        : typeof row.reqId === "string"
          ? row.reqId.trim()
          : typeof row.requirement === "number"
            ? String(row.requirement)
            : "";
    const titleCandidate = typeof row.title === "string" ? row.title.trim() : "";

    const normalizedKey = keyCandidate.toUpperCase().replace(/^\[|\]$/g, "");
    // An explicit ID is authoritative. REQ-N is positional and may be reused
    // across projects. All supplied identifiers must agree on the same row.
    const suppliedId = "requirementItemId" in row || "id" in row;
    const suppliedKey = "requirement" in row || "key" in row || "reqId" in row;
    const targetId = suppliedId ? byId.get(idCandidate)
      : suppliedKey ? byKey.get(normalizedKey)
      : byTitle.get(normalizeTitle(titleCandidate));
    const target = requirements.find((req) => req.id === targetId);
    const duplicateAliases = ["id", "requirementItemId"].filter((k) => k in row).length > 1 ||
      ["requirement", "key", "reqId"].filter((k) => k in row).length > 1;
    if (duplicateAliases || (suppliedId && !targetId) ||
        (targetId && suppliedKey && byKey.get(normalizedKey) !== targetId) ||
        (target && "title" in row && normalizeTitle(target.title) !== normalizeTitle(titleCandidate))) {
      return { ok: false, error: "Coverage identifiers disagree. Export the current spec and check the requirement IDs and order." };
    }
    if (targetId && Object.hasOwn(updates, targetId)) {
      return { ok: false, error: "The report contains more than one response for a requirement." };
    }

    if (!targetId) {
      const label = keyCandidate || idCandidate || titleCandidate || "(unnamed entry)";
      unmatchedEntries.push(label.slice(0, 60));
      continue;
    }

    const status = normalizeStatus(row.status ?? row.result ?? row.state) ?? "PROPOSED";
    const notes = cleanText(row.notes ?? row.evidence ?? row.reason ?? row.details, MAX_NOTE_CHARS);
    updates[targetId] = { status, notes };
  }

  const matchedCount = Object.keys(updates).length;
  if (matchedCount === 0) {
    return {
      ok: false,
      error:
        "No entries matched this project's requirements. Reference requirements by key (REQ-1, REQ-2, ...), ID, or exact title.",
    };
  }

  return {
    ok: true,
    matchedCount,
    totalCount: requirements.length,
    unmatchedEntries,
    updates,
    ...(suggestedSummary ? { suggestedSummary } : {}),
    ...(suggestedApproach ? { suggestedApproach } : {}),
  };
}
