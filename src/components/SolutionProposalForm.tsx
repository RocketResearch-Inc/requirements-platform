"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { FileJson, Upload } from "lucide-react";
import {
  SOLUTION_WITHDRAWN_EVENT,
  shouldClearSubmissionBanner,
} from "@/lib/bounty-display";
import {
  buildCoverageTemplateJson,
  parseCoverageReportJson,
} from "@/lib/coverage-import";
import { formatRequirementKey } from "@/lib/spec-markdown";
import {
  validateCreateSolutionInput,
  type RequirementCoverageStatus,
} from "@/lib/validation";

interface RequirementSpecItem {
  id: string;
  title: string;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
}

interface SolutionProposalFormProps {
  slug: string;
  inviteToken?: string | null;
  viewerLatestSolutionStatus?: string | null;
  requirements: RequirementSpecItem[];
  isAuthenticated: boolean;
  alignmentTool?: { name: string; url: string } | null;
}

export function SolutionProposalForm({
  slug,
  inviteToken,
  viewerLatestSolutionStatus = null,
  requirements,
  isAuthenticated,
  alignmentTool = null,
}: SolutionProposalFormProps) {
  const router = useRouter();
  const previousStatusRef = useRef<string | null>(viewerLatestSolutionStatus);
  const [summary, setSummary] = useState("");
  const [approach, setApproach] = useState("");
  const [repositoryUrl, setRepositoryUrl] = useState("");
  const [deliverableUrl, setDeliverableUrl] = useState("");
  const [deliverableNotes, setDeliverableNotes] = useState("");
  const [coverage, setCoverage] = useState<
    Record<string, { status: RequirementCoverageStatus; notes: string }>
  >(() =>
    Object.fromEntries(
      requirements.map((r) => [r.id, { status: "PROPOSED" as RequirementCoverageStatus, notes: "" }]),
    ),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [showImportDrawer, setShowImportDrawer] = useState(false);
  const [importJsonText, setImportJsonText] = useState("");
  const [importNotice, setImportNotice] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [templateCopied, setTemplateCopied] = useState(false);
  const importFileRef = useRef<HTMLInputElement | null>(null);

  const mustHaveRequirements = requirements.filter((r) => r.priority === "MUST_HAVE");
  const metMustCount = mustHaveRequirements.filter((r) => (coverage[r.id]?.status ?? "PROPOSED") === "MET").length;
  const metTotalCount = requirements.filter((r) => (coverage[r.id]?.status ?? "PROPOSED") === "MET").length;
  const partialTotalCount = requirements.filter((r) => (coverage[r.id]?.status ?? "PROPOSED") === "PARTIAL").length;
  const proposedTotalCount = requirements.length - metTotalCount - partialTotalCount;

  function setAllCoverageStatus(status: RequirementCoverageStatus) {
    setCoverage((prev) =>
      Object.fromEntries(
        requirements.map((r) => [r.id, { status, notes: prev[r.id]?.notes ?? "" }]),
      ),
    );
  }

  function applyImportedCoverage(raw: string) {
    setImportError(null);
    setImportNotice(null);
    const result = parseCoverageReportJson(raw, requirements);
    if (!result.ok) {
      setImportError(result.error);
      return;
    }
    setCoverage((prev) => {
      const next = { ...prev };
      for (const [reqId, update] of Object.entries(result.updates)) {
        next[reqId] = {
          status: update.status,
          notes: update.notes || prev[reqId]?.notes || "",
        };
      }
      return next;
    });
    if (!summary.trim() && result.suggestedSummary) {
      setSummary(result.suggestedSummary);
    }
    if (!approach.trim() && result.suggestedApproach) {
      setApproach(result.suggestedApproach);
    }
    const unmatchedSuffix =
      result.unmatchedEntries.length > 0
        ? ` (${result.unmatchedEntries.length} unmatched ignored)`
        : "";
    setImportNotice(
      `Imported ${result.matchedCount} of ${result.totalCount} requirements${unmatchedSuffix}. Review and edit any row before submitting.`,
    );
  }

  async function handleImportFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (file.size > 64 * 1024) {
      setImportError("Coverage JSON file is too large (max 64 KB).");
      return;
    }
    try {
      const text = await file.text();
      setImportJsonText(text);
      applyImportedCoverage(text);
    } catch {
      setImportError("Could not read the selected JSON file.");
    }
  }

  async function handleCopyCoverageTemplate() {
    setImportError(null);
    const template = buildCoverageTemplateJson(requirements);
    try {
      await navigator.clipboard?.writeText(template);
      setTemplateCopied(true);
      window.setTimeout(() => setTemplateCopied(false), 2000);
    } catch {
      setImportJsonText(template);
      setImportNotice("Loaded coverage JSON template into the editor below.");
    }
  }

  useEffect(() => {
    function handleWithdrawn() {
      setSubmitted((current) =>
        shouldClearSubmissionBanner({
          currentlyShown: current,
          withdrawnEventReceived: true,
        })
          ? false
          : current,
      );
    }
    window.addEventListener(SOLUTION_WITHDRAWN_EVENT, handleWithdrawn);
    return () => {
      window.removeEventListener(SOLUTION_WITHDRAWN_EVENT, handleWithdrawn);
    };
  }, []);

  useEffect(() => {
    const prev = previousStatusRef.current;
    previousStatusRef.current = viewerLatestSolutionStatus;
    setSubmitted((current) =>
      shouldClearSubmissionBanner({
        currentlyShown: current,
        previousViewerSolutionStatus: prev,
        nextViewerSolutionStatus: viewerLatestSolutionStatus,
      })
        ? false
        : current,
    );
  }, [viewerLatestSolutionStatus]);

  if (!isAuthenticated) {
    const returnPath = inviteToken
      ? `/projects/${slug}?invite=${encodeURIComponent(inviteToken)}`
      : `/projects/${slug}`;
    return (
      <section className="rounded-2xl border border-slate-800 bg-[#111725] p-6">
        <h2 className="text-base font-bold text-slate-100">Propose a Solution</h2>
        <p className="mt-1 text-sm text-slate-400">
          An account is required to respond to requirements with a proposed solution.
        </p>
        <button
          type="button"
          onClick={() => router.push(`/signin?returnTo=${encodeURIComponent(returnPath)}`)}
          className="mt-4 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-xs font-bold text-slate-950"
        >
          Sign In to Propose a Solution
        </button>
      </section>
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const payload = {
      summary,
      approach,
      repositoryUrl,
      deliverableUrl,
      deliverableNotes,
      responses: requirements.map((r) => ({
        requirementItemId: r.id,
        status: coverage[r.id]?.status ?? "PROPOSED",
        notes: coverage[r.id]?.notes ?? "",
      })),
    };

    const validation = validateCreateSolutionInput(
      payload,
      requirements.map((r) => r.id),
    );
    if (!validation.ok) {
      setError(validation.errors.join(" "));
      return;
    }

    setSubmitting(true);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/solutions${qs}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });
      const json = (await res.json()) as { error?: string; errors?: string[] };
      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not submit proposed solution.");
        return;
      }
      setSubmitted(true);
      setSummary("");
      setApproach("");
      setRepositoryUrl("");
      setDeliverableUrl("");
      setDeliverableNotes("");
      router.refresh();
    } catch {
      setError("Network error while submitting proposed solution.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-5 rounded-2xl border border-sky-400/25 bg-[#111725] p-6"
    >
      <div>
        <h2 className="text-base font-bold text-slate-100">Propose a Solution</h2>
        <p className="mt-1 text-xs text-slate-400">
          Map your proposed solution directly to each requirement item so the requester can evaluate it objectively.
        </p>
      </div>

      {submitted && (
        <div
          role="status"
          className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200"
        >
          Proposed solution submitted for requester evaluation.
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200"
        >
          {error}
        </div>
      )}

      <div>
        <label htmlFor="sol-summary" className="mb-1 block text-xs font-semibold text-slate-300">
          Solution Summary
        </label>
        <textarea
          id="sol-summary"
          value={summary}
          onChange={(e) => {
            setSummary(e.target.value);
            if (submitted) setSubmitted(false);
          }}
          required
          rows={3}
          placeholder="Summarize what you built or propose to deliver and how it satisfies the spec..."
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
        />
      </div>

      <div>
        <label htmlFor="sol-approach" className="mb-1 block text-xs font-semibold text-slate-300">
          Technical Approach (Optional)
        </label>
        <textarea
          id="sol-approach"
          value={approach}
          onChange={(e) => setApproach(e.target.value)}
          rows={2}
          placeholder="Architecture, tradeoffs, verification steps..."
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="sol-repo" className="mb-1 block text-xs font-semibold text-slate-300">
            Repository URL (Optional)
          </label>
          <input
            id="sol-repo"
            type="url"
            value={repositoryUrl}
            onChange={(e) => setRepositoryUrl(e.target.value)}
            placeholder="https://github.com/..."
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
          />
        </div>
        <div>
          <label htmlFor="sol-deliverable" className="mb-1 block text-xs font-semibold text-slate-300">
            Deliverable / Demo URL (Optional)
          </label>
          <input
            id="sol-deliverable"
            type="url"
            value={deliverableUrl}
            onChange={(e) => setDeliverableUrl(e.target.value)}
            placeholder="https://..."
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
          />
        </div>
      </div>

      {requirements.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
                Requirement-by-Requirement Coverage
              </div>
              <span className="rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                {mustHaveRequirements.length > 0
                  ? `${metMustCount}/${mustHaveRequirements.length} MUST met`
                  : `${metTotalCount}/${requirements.length} met`}
              </span>
              <span className="font-mono text-[11px] text-slate-500">
                {metTotalCount} MET · {partialTotalCount} PARTIAL · {proposedTotalCount} PROPOSED
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setAllCoverageStatus("MET")}
                className="rounded-md border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-emerald-300 hover:bg-emerald-400/20"
              >
                Mark all MET
              </button>
              <button
                type="button"
                onClick={() => setAllCoverageStatus("PROPOSED")}
                className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] font-semibold text-slate-300 hover:border-slate-600"
              >
                Reset to PROPOSED
              </button>
              <button
                type="button"
                aria-expanded={showImportDrawer}
                onClick={() => {
                  setShowImportDrawer((open) => !open);
                  setImportError(null);
                }}
                className="inline-flex items-center gap-1 rounded-md border border-sky-400/35 bg-sky-400/10 px-2.5 py-1 font-mono text-[11px] font-semibold text-sky-300 hover:bg-sky-400/20"
              >
                <FileJson size={12} aria-hidden="true" />
                <span>Import JSON (Optional)</span>
              </button>
            </div>
          </div>

          {showImportDrawer && (
            <div className="space-y-2.5 rounded-xl border border-sky-400/25 bg-[#07090e] p-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-300">
                  Paste or load a coverage summary JSON (using keys <code className="text-sky-300">REQ-1</code>,{" "}
                  <code className="text-sky-300">REQ-2</code>, …) from any agent, test runner
                  {alignmentTool ? (
                    <>
                      , or{" "}
                      <a
                        href={alignmentTool.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sky-300 underline"
                      >
                        {alignmentTool.name}
                      </a>
                    </>
                  ) : null}
                  . Parsed locally in your browser — nothing submits until you review.
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleCopyCoverageTemplate}
                    className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-300 hover:border-sky-400/50"
                  >
                    {templateCopied ? "Template Copied!" : "Copy JSON Template"}
                  </button>
                  <button
                    type="button"
                    onClick={() => importFileRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 font-mono text-[11px] text-slate-300 hover:border-sky-400/50"
                  >
                    <Upload size={11} aria-hidden="true" />
                    <span>Load .json</span>
                  </button>
                  <input
                    ref={importFileRef}
                    type="file"
                    accept="application/json,.json"
                    onChange={handleImportFileChange}
                    className="hidden"
                  />
                </div>
              </div>

              <textarea
                rows={4}
                value={importJsonText}
                onChange={(e) => setImportJsonText(e.target.value)}
                aria-label="Coverage report JSON"
                placeholder={'{"schemaVersion":"getreqs.coverage.v1","responses":[{"requirement":"REQ-1","status":"MET","notes":"Verified by unit tests"}]}'}
                className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />

              {importError && (
                <div role="alert" className="rounded-md border border-rose-400/35 bg-rose-400/10 px-2.5 py-1.5 text-xs text-rose-200">
                  {importError}
                </div>
              )}
              {importNotice && (
                <div role="status" className="rounded-md border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-1.5 text-xs text-emerald-200">
                  {importNotice}
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowImportDrawer(false);
                    setImportError(null);
                  }}
                  className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1 text-xs font-semibold text-slate-300"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => applyImportedCoverage(importJsonText)}
                  className="rounded-md border border-sky-400/45 bg-sky-400/15 px-3 py-1 text-xs font-bold text-sky-200 hover:bg-sky-400/25"
                >
                  Apply to Checklist
                </button>
              </div>
            </div>
          )}

          {requirements.map((req, index) => {
            const currentStatus = coverage[req.id]?.status ?? "PROPOSED";
            const reqKey = formatRequirementKey(index);
            const statusTone =
              currentStatus === "MET"
                ? "border-emerald-400/45 bg-emerald-400/10 text-emerald-200"
                : currentStatus === "PARTIAL"
                  ? "border-amber-400/45 bg-amber-400/10 text-amber-200"
                  : "border-slate-700 bg-[#07090e] text-slate-100";
            return (
              <div
                key={req.id}
                className="grid gap-2 rounded-xl border border-slate-800 bg-[#0d111a] p-3 sm:grid-cols-[1fr_130px]"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-200">
                    <span className="font-mono text-[10px] text-slate-500">{reqKey}</span>
                    <span
                      className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                        req.priority === "MUST_HAVE"
                          ? "border border-sky-400/40 bg-sky-400/15 text-sky-300"
                          : "border border-slate-700 bg-slate-800 text-slate-400"
                      }`}
                    >
                      {req.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                    </span>
                    <span>{req.title}</span>
                  </div>
                  <input
                    type="text"
                    value={coverage[req.id]?.notes ?? ""}
                    onChange={(e) =>
                      setCoverage((prev) => ({
                        ...prev,
                        [req.id]: {
                          status: prev[req.id]?.status ?? "PROPOSED",
                          notes: e.target.value,
                        },
                      }))
                    }
                    placeholder="Proof or note on how this requirement is satisfied..."
                    className="w-full rounded-md border border-slate-800 bg-[#07090e] px-2.5 py-1 text-xs text-slate-200"
                  />
                </div>

                <select
                  value={currentStatus}
                  onChange={(e) =>
                    setCoverage((prev) => ({
                      ...prev,
                      [req.id]: {
                        status: e.target.value as RequirementCoverageStatus,
                        notes: prev[req.id]?.notes ?? "",
                      },
                    }))
                  }
                  aria-label={`Coverage status for ${req.title}`}
                  className={`self-start rounded-md border px-2.5 py-1.5 font-mono text-xs font-semibold ${statusTone}`}
                >
                  <option value="MET">MET</option>
                  <option value="PARTIAL">PARTIAL</option>
                  <option value="PROPOSED">PROPOSED</option>
                </select>
              </div>
            );
          })}
        </div>
      )}

      <div>
        <label htmlFor="sol-notes" className="mb-1 block text-xs font-semibold text-slate-300">
          Deliverable Notes (Optional)
        </label>
        <input
          id="sol-notes"
          value={deliverableNotes}
          onChange={(e) => setDeliverableNotes(e.target.value)}
          placeholder="How to run, verify, or review the deliverable..."
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
        />
      </div>

      <div className="flex justify-end border-t border-slate-800 pt-4">
        <button
          type="submit"
          disabled={submitting}
          className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-5 py-2 text-sm font-bold text-slate-950 disabled:opacity-60"
        >
          {submitting ? "Submitting..." : "Submit Proposed Solution"}
        </button>
      </div>
    </form>
  );
}
