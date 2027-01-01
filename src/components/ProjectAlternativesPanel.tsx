"use client";

import { GroundedSearchResult } from "@/components/GroundedSearchResult";
import type { GroundedAnswer } from "@/lib/ai/discovery-providers";
import { useMemo, useRef, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  FileJson,
  Plus,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  buildAlternativesResearchPrompt,
  buildMatrixRequirementRefs,
  extractBudgetFromDescription,
  getCandidateCell,
  isCellSubstantiated,
  isCellUntouched,
  parseAlternativesImportJson,
  rankAlternativeCandidates,
  sanitizeExternalHttpsUrl,
  type AlternativeAssessment,
  type AlternativeCandidate,
  type AlternativeCellStatus,
  type AlternativeEvidenceSource,
} from "@/lib/existing-solutions";
import type { PersistedProjectAlternative } from "@/lib/project-alternatives-service";
import type { RequirementDraftInput } from "@/lib/validation";

interface ProjectAlternativesPanelProps {
  slug: string;
  inviteToken?: string | null;
  projectTitle: string;
  projectDescription: string;
  projectDeliverable: string;
  projectTags: string[];
  projectVisibility: "PUBLIC" | "PRIVATE";
  requirements: RequirementDraftInput[];
  requirementIds: string[];
  initialAlternatives: PersistedProjectAlternative[];
  currentUserId: string | null;
  currentUserRole: string | null;
  isRequester: boolean;
  readOnly: boolean;
  aiDiscoveryEnabled: boolean;
  aiDiscoveryProcessor?: string;
  aiDiscoveryAllowPrivateProjects: boolean;
  isProActive: boolean;
}

const STATUS_BADGE: Record<
  AlternativeCellStatus,
  { symbol: string; label: string; cls: string }
> = {
  MET: {
    symbol: "✓",
    label: "Met",
    cls: "border-emerald-400/35 bg-emerald-400/15 text-emerald-200 hover:border-emerald-400/70",
  },
  PARTIAL: {
    symbol: "~",
    label: "Partial",
    cls: "border-amber-400/35 bg-amber-400/15 text-amber-200 hover:border-amber-400/70",
  },
  UNMET: {
    symbol: "✕",
    label: "Unmet",
    cls: "border-rose-400/40 bg-rose-400/15 text-rose-200 hover:border-rose-400/70",
  },
  UNKNOWN: {
    symbol: "?",
    label: "Unknown",
    cls: "border-slate-700 bg-[#0d111a] text-slate-400 hover:border-sky-400/50 hover:text-slate-200",
  },
};

function toCandidate(alt: PersistedProjectAlternative): AlternativeCandidate {
  return {
    id: alt.id,
    name: alt.name,
    kind: "EXISTING_PRODUCT",
    url: alt.url,
    pricing: alt.pricing,
    summary: alt.summary,
    assessments: alt.assessments,
  };
}

export function ProjectAlternativesPanel({
  slug,
  inviteToken,
  projectTitle,
  projectDescription,
  projectDeliverable,
  projectTags,
  projectVisibility,
  requirements,
  requirementIds,
  initialAlternatives,
  currentUserId,
  currentUserRole,
  isRequester,
  readOnly,
  aiDiscoveryEnabled,
  aiDiscoveryProcessor,
  aiDiscoveryAllowPrivateProjects,
  isProActive,
}: ProjectAlternativesPanelProps) {
  const [alternatives, setAlternatives] = useState<PersistedProjectAlternative[]>(initialAlternatives);
  const [answer, setAnswer] = useState<GroundedAnswer | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newUrl, setNewUrl] = useState("");
  const [newPricing, setNewPricing] = useState("");
  const [newSummary, setNewSummary] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [aiScanning, setAiScanning] = useState(false);
  const [stagedAiCandidates, setStagedAiCandidates] = useState<
    Array<{ candidate: AlternativeCandidate; transientOnly: boolean }>
  >([]);

  const [selectedCell, setSelectedCell] = useState<{
    alternativeId: string;
    requirementKey: string;
  } | null>(null);

  const reqRefs = useMemo(() => buildMatrixRequirementRefs(requirements), [requirements]);
  const budgetSummary = useMemo(
    () => extractBudgetFromDescription(projectDescription),
    [projectDescription],
  );
  const ranked = useMemo(
    () =>
      rankAlternativeCandidates(alternatives.map(toCandidate), reqRefs, {
        budgetText: budgetSummary,
        description: projectDescription,
      }),
    [alternatives, reqRefs, budgetSummary, projectDescription],
  );
  const altById = useMemo(
    () => new Map(alternatives.map((a) => [a.id, a])),
    [alternatives],
  );

  const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
  const canContribute = Boolean(currentUserId) && !readOnly;
  const canRunAiDiscovery =
    canContribute &&
    aiDiscoveryEnabled &&
    (projectVisibility === "PUBLIC" || aiDiscoveryAllowPrivateProjects);

  function canEditAlternative(alt: PersistedProjectAlternative): boolean {
    if (!currentUserId || readOnly) return false;
    return isRequester || alt.authorId === currentUserId || currentUserRole === "ADMIN";
  }

  async function persistNewCandidate(payload: {
    name: string;
    url?: string | null;
    pricing?: string | null;
    summary?: string | null;
    assessments?: AlternativeAssessment[];
  }): Promise<boolean> {
    const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/alternatives${qs}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...payload, requirementIds }),
    });
    const json = (await res.json()) as { alternative?: PersistedProjectAlternative; error?: string };
    if (!res.ok || !json.alternative) {
      setError(json.error ?? "Could not save candidate.");
      return false;
    }
    setAlternatives((prev) => [json.alternative!, ...prev]);
    return true;
  }

  async function handleAddManual(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const ok = await persistNewCandidate({
        name: newName.trim(),
        url: newUrl.trim() || null,
        pricing: newPricing.trim() || null,
        summary: newSummary.trim() || null,
        assessments: [],
      });
      if (ok) {
        setNewName("");
        setNewUrl("");
        setNewPricing("");
        setNewSummary("");
        setShowAddForm(false);
        setNotice("Candidate added to the project alternatives matrix.");
      }
    } finally {
      setBusy(false);
    }
  }

  // Serialize edits in input order, applying each patch to the last server
  // response. A blur and a change may fire before React renders either edit.
  const saves = useRef(Promise.resolve());
  const savedRows = useRef(new Map<string, PersistedProjectAlternative>());
  function handleSaveCell(
    alternativeId: string,
    requirementKey: string,
    patch: Partial<AlternativeAssessment>,
  ) {
    const alt = altById.get(alternativeId);
    if (!alt || !canEditAlternative(alt)) return;
    setError(null);
    saves.current = saves.current.then(async () => {
      const latest = savedRows.current.get(alternativeId) ?? alt;
      const current = getCandidateCell(toCandidate(latest), requirementKey);
      const next = { ...current, ...patch, requirementKey };
      if (JSON.stringify(next) === JSON.stringify(current)) return;
      const assessments = [...latest.assessments.filter(a => a.requirementKey !== requirementKey), next];
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/alternatives/${encodeURIComponent(alternativeId)}${qs}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ assessments, requirementIds, expectedUpdatedAt: latest.updatedAt }),
        },
      );
      const json = (await res.json()) as { alternative?: PersistedProjectAlternative; error?: string };
      if (!res.ok || !json.alternative) {
        setError(json.error ?? "Could not update assessment.");
        return;
      }
      const saved = json.alternative;
      savedRows.current.set(alternativeId, saved);
      setAlternatives(prev => prev.map(item => item.id === alternativeId ? saved : item));
    }).catch(() => setError("Save interrupted. Refresh to check the latest assessment."));
  }

  async function handleDelete(alternativeId: string) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/alternatives/${encodeURIComponent(alternativeId)}${qs}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: string };
        setError(json.error ?? "Could not remove candidate.");
        return;
      }
      setAlternatives((prev) => prev.filter((a) => a.id !== alternativeId));
      if (selectedCell?.alternativeId === alternativeId) setSelectedCell(null);
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyResearchPrompt() {
    const prompt = buildAlternativesResearchPrompt({
      title: projectTitle,
      description: projectDescription,
      deliverable: projectDeliverable,
      requirements: reqRefs,
      existingCandidateNames: alternatives.map((a) => a.name),
    });
    try {
      await navigator.clipboard.writeText(prompt);
      setPromptCopied(true);
      window.setTimeout(() => setPromptCopied(false), 2000);
    } catch {
      setError("Clipboard blocked by browser.");
    }
  }

  async function handleImportJson() {
    setError(null);
    setNotice(null);
    const parsed = parseAlternativesImportJson(importText, reqRefs);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    let saved = 0;
    try {
      for (const cand of parsed.candidates) {
        if (alternatives.some((a) => a.name.toLowerCase() === cand.name.toLowerCase())) continue;
        const ok = await persistNewCandidate({
          name: cand.name,
          url: cand.url,
          pricing: cand.pricing,
          summary: cand.summary,
          assessments: cand.assessments,
        });
        if (ok) saved += 1;
      }
      if (saved > 0) {
        setNotice(`Saved ${saved} imported candidate${saved === 1 ? "" : "s"} to the matrix.`);
        setImportText("");
        setShowImport(false);
      }
    } finally {
      setBusy(false);
    }
  }

  const [offerPaidRun, setOfferPaidRun] = useState(false);

  async function handleAiDiscoveryScan() {
    setOfferPaidRun(false);
    setAiScanning(true);
    setError(null);
    setNotice(null);
    try {
      setAnswer(null);
      const res = await fetch("/api/ai/discover-solutions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(offerPaidRun ? { "X-Use-Discovery-Credit": "1" } : {}),
        },
        body: JSON.stringify(projectVisibility === "PUBLIC" ? { projectSlug: slug } : {
          title: projectTitle,
          description: projectDescription,
          deliverable: projectDeliverable,
          tags: projectTags,
          visibility: projectVisibility,
          requirements,
          existingCandidateNames: alternatives.map((a) => a.name),
        }),
      });
      const json = (await res.json()) as {
        candidates?: AlternativeCandidate[];
        processorLabel?: string;
        groundedAnswer?: GroundedAnswer;
        transientOnly?: boolean;
        error?: string;
        bonusCredits?: number;
      };
      if (res.status === 429 && (json.bonusCredits ?? 0) > 0) setOfferPaidRun(true);
      if (res.ok && json.groundedAnswer) {
        setAnswer(json.groundedAnswer);
        return;
      }
      if (!res.ok || !json.candidates) {
        setError(json.error ?? "External discovery scan failed.");
        return;
      }
      setStagedAiCandidates(
        json.candidates.map((candidate) => ({
          candidate,
          transientOnly: Boolean(json.transientOnly),
        })),
      );
      setNotice(
        `Found ${json.candidates.length} candidate${json.candidates.length === 1 ? "" : "s"} via ${json.processorLabel ?? aiDiscoveryProcessor ?? "AI search"}. Review below before saving any candidate to the project.`,
      );
    } catch {
      setError("Network error while running external solution discovery.");
    } finally {
      setAiScanning(false);
      try {
        const channel = new BroadcastChannel("getreqs-ai-quota");
        channel.postMessage({ type: "discovery-quota" });
        channel.close();
      } catch {
        // Other tabs can still refresh when they regain focus.
      }
    }
  }

  async function handleSaveStagedAiCandidate(candidate: AlternativeCandidate) {
    setBusy(true);
    setError(null);
    try {
      const ok = await persistNewCandidate({
        name: candidate.name,
        url: candidate.url,
        pricing: candidate.pricing,
        summary: candidate.summary,
        assessments: candidate.assessments,
      });
      if (ok) {
        setStagedAiCandidates((prev) =>
          prev.filter((item) => item.candidate.name !== candidate.name),
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const activeAlt = selectedCell ? altById.get(selectedCell.alternativeId) ?? null : null;
  const activeReq = selectedCell
    ? reqRefs.find((r) => r.key === selectedCell.requirementKey) ?? null
    : null;
  const activeCell =
    activeAlt && activeReq ? getCandidateCell(toCandidate(activeAlt), activeReq.key) : null;
  const activeEditable = activeAlt && canEditAlternative(activeAlt) &&
    (isRequester || activeCell?.source !== "REQUESTER_CONFIRMED");

  const top = ranked[0] ?? null;

  return (
    <section
      id="existing-alternatives"
      className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            Existing Solutions Compared ({alternatives.length})
          </h2>
          <p className="max-w-2xl text-xs leading-relaxed text-slate-400">
            Track existing products or open-source tools against these requirements to verify whether a suitable
            solution already exists—or clarify the exact unmet gap builders should solve.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canRunAiDiscovery && (
            <button
              type="button"
              disabled={aiScanning}
              onClick={handleAiDiscoveryScan}
              title={
                aiDiscoveryProcessor
                  ? `Sends public title, context, and requirements to ${aiDiscoveryProcessor}`
                  : undefined
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-400/20 disabled:opacity-60"
            >
              <Sparkles size={12} aria-hidden="true" />
              {aiScanning ? "Searching web..." : offerPaidRun ? "Search with 1 paid credit" : isProActive ? "Scan Existing Solutions (AI)" : "Scan Existing Solutions (Pro)"}
            </button>
          )}
          {canContribute && (
            <>
              <button
                type="button"
                onClick={() => setShowAddForm((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
              >
                <Plus size={12} aria-hidden="true" />
                Add Existing Tool
              </button>
              <button
                type="button"
                onClick={() => setShowImport((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:border-emerald-400/40"
              >
                <FileJson size={12} aria-hidden="true" />
                Import JSON
              </button>
            </>
          )}
          <button
            type="button"
            onClick={handleCopyResearchPrompt}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0d111a] px-2.5 py-1.5 text-xs font-medium text-slate-300 hover:border-sky-400/40"
          >
            {promptCopied ? (
              <>
                <Check size={12} className="text-emerald-400" aria-hidden="true" />
                Copied Prompt
              </>
            ) : (
              <>
                <Copy size={12} aria-hidden="true" />
                Copy Research Prompt
              </>
            )}
          </button>
        </div>
      </div>

      {canRunAiDiscovery && (
        <p className="text-xs text-slate-300">
          Web search sends the title, description, deliverable, tags, requirements and tool names to {aiDiscoveryProcessor}.
          Keep confidential information out. {aiDiscoveryProcessor?.includes("Google Search") &&
            "Google keeps search data for 30 days. Results stay separate from your matrix."}
        </p>
      )}
      {answer && (
        <GroundedSearchResult
          answer={answer}
          dismiss={() => setAnswer(null)}
        />
      )}

      {notice && (
        <div role="status" className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {stagedAiCandidates.length > 0 && (
        <div className="space-y-2.5 rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-emerald-200">
              AI-Discovered Candidates (Review Before Saving)
            </span>
            <button
              type="button"
              onClick={() => setStagedAiCandidates([])}
              className="text-[11px] text-slate-400 hover:text-slate-200"
            >
              Dismiss all
            </button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {stagedAiCandidates.map(({ candidate, transientOnly }) => (
              <div
                key={candidate.name}
                className="flex flex-col justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d111a] p-3"
              >
                <div className="space-y-1">
                  <div className="font-bold text-slate-100">{candidate.name}</div>
                  {candidate.pricing && <div className="text-[11px] text-slate-400">{candidate.pricing}</div>}
                  {candidate.summary && <p className="text-[11px] text-slate-300">{candidate.summary}</p>}
                  {transientOnly && (
                    <p className="text-[10px] text-amber-300">
                      Transient preview only — verify independently before entering your own summary.
                    </p>
                  )}
                </div>
                {!transientOnly && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleSaveStagedAiCandidate(candidate)}
                    className="self-start rounded-md border border-emerald-400/40 bg-emerald-400/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-400/25"
                  >
                    + Save to Project Matrix
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {showAddForm && canContribute && (
        <form onSubmit={handleAddManual} className="space-y-3 rounded-xl border border-slate-700 bg-[#0d111a] p-4 text-xs">
          <div className="font-semibold text-slate-100">Add an existing product or open-source alternative</div>
          <div className="grid gap-3 sm:grid-cols-3">
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Product name *"
              required
              className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <input
              value={newUrl}
              onChange={(e) => setNewUrl(e.target.value)}
              placeholder="Website URL (https://...)"
              className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <input
              value={newPricing}
              onChange={(e) => setNewPricing(e.target.value)}
              placeholder="Pricing (e.g., $20 one-time / MIT)"
              className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
            />
          </div>
          <input
            value={newSummary}
            onChange={(e) => setNewSummary(e.target.value)}
            placeholder="Brief note on how it relates to this spec (optional)"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-slate-100 focus:border-sky-400 focus:outline-none"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowAddForm(false)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300">
              Cancel
            </button>
            <button type="submit" disabled={busy} className="rounded-lg bg-sky-400 px-3 py-1.5 font-bold text-slate-950">
              Save Candidate
            </button>
          </div>
        </form>
      )}

      {showImport && canContribute && (
        <div className="space-y-2 rounded-xl border border-emerald-400/30 bg-[#0d111a] p-4 text-xs">
          <div className="font-semibold text-slate-100">Import getreqs.alternatives.v1 JSON</div>
          <textarea
            rows={4}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder='{"schemaVersion": "getreqs.alternatives.v1", "candidates": [...]}'
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] p-2.5 font-mono text-[11px] text-slate-200"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowImport(false)} className="rounded-lg border border-slate-700 px-3 py-1.5 text-slate-300">
              Cancel
            </button>
            <button type="button" disabled={busy} onClick={handleImportJson} className="rounded-lg bg-emerald-400 px-3 py-1.5 font-bold text-slate-950">
              Import &amp; Save
            </button>
          </div>
        </div>
      )}

      {alternatives.length === 0 ? (
        <p className="text-xs text-slate-500">
          No existing alternatives logged yet. {canContribute ? "Add a known tool or paste research JSON to compare gaps." : "Sign in to contribute existing alternatives."}
        </p>
      ) : (
        <div className="space-y-3">
          {top && (
            <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#0d111a] px-3.5 py-2.5 text-xs text-slate-300">
              {top.outcome === "COMPLETE_MATCH" ? (
                <CheckCircle2 size={14} className="shrink-0 text-emerald-400" aria-hidden="true" />
              ) : (
                <XCircle size={14} className="shrink-0 text-sky-300" aria-hidden="true" />
              )}
              <span>
                <strong className="text-slate-100">{top.candidate.name}</strong> ·{" "}
                {top.isUnassessed
                  ? "Unassessed"
                  : `${top.verifiedMustMet}/${top.mustTotal} Must-Haves verified · ${top.mustMet}/${top.mustTotal} claimed`}
                {top.unmetMustKeys.length > 0 && ` · Unmet ${top.unmetMustKeys.join(", ")}`}
                {top.budgetEvaluation.status === "EXCEEDS_CEILING" && " · Over hard ceiling"}
                {top.budgetEvaluation.status === "UNKNOWN" && " · Budget fit unknown"}
                . Click any cell to inspect{canContribute ? " or verify" : ""} evidence.
              </span>
            </div>
          )}

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full min-w-[520px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-[#0d111a]">
                  <th className="p-3 font-mono text-[11px] uppercase tracking-wider text-slate-400">
                    Requirement
                  </th>
                  {ranked.map((entry) => {
                    const alt = altById.get(entry.candidate.id);
                    return (
                      <th key={entry.candidate.id} className="min-w-[140px] p-3 align-top">
                        <div className="flex items-start justify-between gap-1.5">
                          <div className="space-y-0.5">
                            {entry.candidate.url ? (
                              <a
                                href={entry.candidate.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-bold text-slate-100 hover:text-sky-300 hover:underline"
                              >
                                {entry.candidate.name}
                                <ExternalLink size={10} aria-hidden="true" />
                              </a>
                            ) : (
                              <span className="font-bold text-slate-100">{entry.candidate.name}</span>
                            )}
                            {entry.candidate.pricing && (
                              <div className="text-[10px] font-normal text-slate-400">{entry.candidate.pricing}</div>
                            )}
                            <div className="font-mono text-[10px] text-sky-300">
                              {entry.isUnassessed
                                ? "Unassessed"
                                : `${entry.verifiedMustMet}/${entry.mustTotal} verified · ${entry.mustMet}/${entry.mustTotal} claimed`}
                            </div>
                            {entry.budgetEvaluation.status === "EXCEEDS_CEILING" && <div>Over hard ceiling</div>}
                            {entry.budgetEvaluation.status === "UNKNOWN" && <div>Budget fit unknown</div>}
                          </div>
                          {alt && canEditAlternative(alt) && (
                            <button
                              type="button"
                              aria-label={`Remove ${alt.name}`}
                              onClick={() => handleDelete(alt.id)}
                              className="text-slate-600 hover:text-rose-300"
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {reqRefs.map((req) => (
                  <tr key={req.key} className="bg-[#111725]">
                    <td className="p-3 align-top">
                      <div className="flex items-start gap-2">
                        <span className="font-mono text-[10px] text-slate-500">{req.key}</span>
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                            req.priority === "MUST_HAVE"
                              ? "bg-sky-400/15 text-sky-300"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {req.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                        </span>
                        <span className="text-slate-200">{req.title}</span>
                      </div>
                    </td>
                    {ranked.map((entry) => {
                      const cell = getCandidateCell(entry.candidate, req.key);
                      const badge = STATUS_BADGE[cell.status];
                      const untouched = isCellUntouched(cell);
                      const substantiated = isCellSubstantiated(cell);
                      const cellEvidenceLabel = untouched ? "—"
                        : !substantiated ? "Unverified"
                        : cell.source === "REQUESTER_CONFIRMED" ? "Confirmed"
                        : cell.source === "COMMUNITY_TESTED" ? "Tested" : "Doc";
                      const selected =
                        selectedCell?.alternativeId === entry.candidate.id &&
                        selectedCell?.requirementKey === req.key;
                      return (
                        <td key={entry.candidate.id} className="p-2 text-center align-middle">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedCell({
                                alternativeId: entry.candidate.id,
                                requirementKey: req.key,
                              })
                            }
                            className={`inline-flex w-full flex-col items-center rounded-lg border px-2 py-1.5 transition ${badge.cls} ${
                              selected ? "ring-2 ring-sky-400" : ""
                            }`}
                          >
                            <span className="font-mono text-xs font-bold">
                              {badge.symbol} {badge.label}
                            </span>
                            <span className="text-[10px] opacity-80">{cellEvidenceLabel}</span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {activeAlt && activeReq && activeCell && (
            <div className="space-y-3 rounded-xl border border-sky-400/35 bg-[#0d111a] p-4 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className="font-mono text-[11px] font-semibold text-sky-300">
                    {activeAlt.name} · {activeReq.key}
                  </span>
                  <p className="text-slate-200">{activeReq.title}</p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedCell(null)}
                  className="text-[11px] text-slate-400 hover:text-slate-200"
                >
                  Close
                </button>
              </div>

              {activeEditable ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <select
                    aria-label="Cell status"
                    value={activeCell.status}
                    onChange={(e) =>
                      handleSaveCell(activeAlt.id, activeReq.key, {
                        status: e.target.value as AlternativeCellStatus,
                      })
                    }
                    className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="MET">✓ Met</option>
                    <option value="PARTIAL">~ Partial</option>
                    <option value="UNMET">✕ Unmet</option>
                    <option value="UNKNOWN">? Unknown</option>
                  </select>
                  <select
                    aria-label="Verification level"
                    value={activeCell.source}
                    onChange={(e) =>
                      handleSaveCell(activeAlt.id, activeReq.key, {
                        source: e.target.value as AlternativeEvidenceSource,
                      })
                    }
                    className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="DOCUMENTED">Documented</option>
                    <option value="COMMUNITY_TESTED">Independently tested</option>
                    {isRequester && (
                      <option value="REQUESTER_CONFIRMED">Requester-confirmed</option>
                    )}
                  </select>
                  <input
                    aria-label="Evidence explanation"
                    defaultValue={activeCell.evidence ?? ""}
                    key={`${activeAlt.id}-${activeReq.key}-ev`}
                    onBlur={(e) =>
                      handleSaveCell(activeAlt.id, activeReq.key, {
                        evidence: e.target.value.trim() || null,
                      })
                    }
                    placeholder="Evidence or test notes (8+ characters)"
                    className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                  <input
                    aria-label="Remaining uncertainty"
                    defaultValue={activeCell.uncertainty ?? ""}
                    key={`${activeAlt.id}-${activeReq.key}-uncertainty`}
                    onBlur={(e) => handleSaveCell(activeAlt.id, activeReq.key, {
                      uncertainty: e.target.value.trim() || null,
                    })}
                    placeholder="Remaining uncertainty (clear once resolved)"
                    className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                  <input
                    aria-label="Evidence source URL"
                    defaultValue={activeCell.sourceUrl ?? ""}
                    key={`${activeAlt.id}-${activeReq.key}-url`}
                    onBlur={(e) =>
                      handleSaveCell(activeAlt.id, activeReq.key, {
                        sourceUrl: sanitizeExternalHttpsUrl(e.target.value),
                      })
                    }
                    placeholder="Source URL (https://...)"
                    className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-slate-100"
                  />
                </div>
              ) : (
                <div className="space-y-1.5 text-slate-300">
                  <p>
                    <strong>Evidence:</strong> {activeCell.evidence ?? "No written evidence yet."}
                  </p>
                  {activeCell.uncertainty && (
                    <p className="text-slate-400">
                      <strong>Remaining uncertainty:</strong> {activeCell.uncertainty}
                    </p>
                  )}
                  {sanitizeExternalHttpsUrl(activeCell.sourceUrl) && (
                    <a
                      href={sanitizeExternalHttpsUrl(activeCell.sourceUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                    >
                      View source
                      <ExternalLink size={11} aria-hidden="true" />
                    </a>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
