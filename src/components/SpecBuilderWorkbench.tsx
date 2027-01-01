"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Check,
  CheckCircle2,
  Circle,
  Compass,
  Copy,
  Download,
  FileEdit,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import {
  ExistingSolutionsMatrix,
  type GroundedDiscoveryState,
} from "@/components/ExistingSolutionsMatrix";
import { GuidedInterviewPanel } from "@/components/GuidedInterviewPanel";
import { reorderRequirements, saveRequirementDraft } from "@/lib/draft-storage";
import { remapAssessments, type AlternativeCandidate } from "@/lib/existing-solutions";
import {
  createInitialInterviewAnswers,
  synthesizeInterviewSpec,
  type GuidedInterviewAnswers,
} from "@/lib/guided-interview";
import {
  SPEC_BUILDER_PRESETS,
  buildClientSpecExports,
  evaluateSpecCompleteness,
  type SpecBuilderDraft,
} from "@/lib/spec-builder";

interface QuotaView {
  remaining: number;
  limit: number;
  resetAt?: string;
}

interface SpecBuilderWorkbenchProps {
  appName: string;
  draftStorageEnabled: boolean;
  initialMode?: "guide" | "direct";
  initialPresetId?: string | null;
  aiInterviewEnabled?: boolean;
  aiDiscoveryEnabled?: boolean;
  aiSpecProcessor?: string;
  aiDiscoveryProcessor?: string;
  isProActive?: boolean;
  initialDiscoveryQuota?: QuotaView | null;
  initialSharedDiscoveryQuota?: QuotaView | null;
  initialInterviewQuota?: QuotaView | null;
}

const EMPTY_DRAFT: SpecBuilderDraft = {
  title: "",
  description: "",
  deliverable: "",
  acceptanceChecks: "",
  tagsText: "",
  requirements: [],
};

function resolveInitialDraft(presetId?: string | null): SpecBuilderDraft {
  if (presetId) {
    const found = SPEC_BUILDER_PRESETS.find((p) => p.id === presetId);
    if (found) return found.draft;
  }
  return SPEC_BUILDER_PRESETS[0].draft;
}

export function SpecBuilderWorkbench({
  appName,
  draftStorageEnabled,
  initialMode = "direct",
  initialPresetId = null,
  aiInterviewEnabled = false,
  aiDiscoveryEnabled = false,
  aiSpecProcessor,
  aiDiscoveryProcessor,
  isProActive = false,
  initialDiscoveryQuota = null,
  initialSharedDiscoveryQuota = null,
  initialInterviewQuota = null,
}: SpecBuilderWorkbenchProps) {
  const router = useRouter();
  const [mode, setMode] = useState<"guide" | "direct">(initialMode);
  const [resetVersion, setResetVersion] = useState(0);
  const [discoveryQuota, setDiscoveryQuota] = useState<QuotaView | null>(initialDiscoveryQuota);
  const [sharedDiscoveryQuota, setSharedDiscoveryQuota] = useState<QuotaView | null>(
    initialSharedDiscoveryQuota,
  );
  const updateDiscoveryQuota = useCallback((personal?: QuotaView | null, shared?: QuotaView | null) => {
    if (personal !== undefined) setDiscoveryQuota(personal);
    if (shared !== undefined) setSharedDiscoveryQuota(shared);
  }, []);
  const [interviewQuota, setInterviewQuota] = useState<QuotaView | null>(initialInterviewQuota);
  const [interviewAnswers, setInterviewAnswers] = useState<GuidedInterviewAnswers>(() =>
    createInitialInterviewAnswers(),
  );
  const [draft, setDraft] = useState<SpecBuilderDraft>(() =>
    initialMode === "guide" ? EMPTY_DRAFT : resolveInitialDraft(initialPresetId),
  );
  const [candidates, setCandidates] = useState<AlternativeCandidate[]>([]);
  const [groundedDiscovery, setGroundedDiscovery] = useState<GroundedDiscoveryState | null>(null);
  const [newReqTitle, setNewReqTitle] = useState("");
  const [newReqPriority, setNewReqPriority] = useState<"MUST_HAVE" | "NICE_TO_HAVE">("MUST_HAVE");
  const [previewTab, setPreviewTab] = useState<"markdown" | "json">("markdown");
  const [copiedMode, setCopiedMode] = useState<"markdown" | "json" | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  const interviewSynthesis = useMemo(
    () => synthesizeInterviewSpec(interviewAnswers),
    [interviewAnswers],
  );
  const completeness = useMemo(() => evaluateSpecCompleteness(draft), [draft]);
  const exports = useMemo(() => buildClientSpecExports(draft, appName), [draft, appName]);

  const hasUnsavedUserWork = useMemo(() => {
    const isUntouchedEmpty = JSON.stringify(draft) === JSON.stringify(EMPTY_DRAFT);
    const isUntouchedPreset = SPEC_BUILDER_PRESETS.some(
      (preset) => JSON.stringify(preset.draft) === JSON.stringify(draft),
    );
    return (!isUntouchedEmpty && !isUntouchedPreset) || candidates.length > 0;
  }, [draft, candidates.length]);

  useEffect(() => {
    if (!hasUnsavedUserWork) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [hasUnsavedUserWork]);

  function replaceRequirements(next: SpecBuilderDraft) {
    setCandidates(prev => prev.map(candidate => ({
      ...candidate,
      assessments: remapAssessments(candidate.assessments, draft.requirements, next.requirements),
    })));
    setDraft(next);
  }

  function handleInterviewChange(nextAnswers: GuidedInterviewAnswers) {
    const changedDirectly = JSON.stringify(draft) !== JSON.stringify(interviewSynthesis.draft) &&
      JSON.stringify(draft) !== JSON.stringify(EMPTY_DRAFT) &&
      (!SPEC_BUILDER_PRESETS.some(p => p.draft === draft) || candidates.length > 0);
    if (changedDirectly && !window.confirm(
      "Updating your interview will replace direct edits with the interview answers, including your requirement list. Continue?",
    )) {
      setMode("direct");
      return false;
    }
    setInterviewAnswers(nextAnswers);
    const synthesized = synthesizeInterviewSpec(nextAnswers);
    replaceRequirements(synthesized.draft);
    setHandoffNotice(null);
    return true;
  }

  function handleAcceptSuggestedAddition(title: string, isDealbreaker: boolean) {
    const nextAnswers: GuidedInterviewAnswers = isDealbreaker
      ? {
          ...interviewAnswers,
          confirmedConstraints: [...interviewAnswers.confirmedConstraints, title],
        }
      : {
          ...interviewAnswers,
          confirmedCapabilities: [...interviewAnswers.confirmedCapabilities, title],
        };
    handleInterviewChange(nextAnswers);
  }

  function addRequirement() {
    const trimmed = newReqTitle.trim();
    if (trimmed.length < 3) return;
    setDraft((prev) => ({
      ...prev,
      requirements: [...prev.requirements, { title: trimmed, priority: newReqPriority }],
    }));
    setNewReqTitle("");
  }

  function removeRequirement(index: number) {
    replaceRequirements({
      ...draft,
      requirements: draft.requirements.filter((_, i) => i !== index),
    });
  }

  function moveRequirement(index: number, direction: -1 | 1) {
    replaceRequirements({
      ...draft,
      requirements: reorderRequirements(draft.requirements, index, direction),
    });
  }

  function togglePriority(index: number) {
    setDraft((prev) => ({
      ...prev,
      requirements: prev.requirements.map((item, i) =>
        i === index
          ? {
              ...item,
              priority: item.priority === "MUST_HAVE" ? "NICE_TO_HAVE" : "MUST_HAVE",
            }
          : item,
      ),
    }));
  }

  function handleFocusUnmetGaps(unmetKeys: string[], topCandidateName: string) {
    const note = `\n\n## Remaining Unmet Gaps vs. ${topCandidateName}\nExisting alternative ${topCandidateName} did not satisfy or verify: ${unmetKeys.join(", ")}. A qualifying solution should address these gaps cleanly.`;
    setDraft((prev) =>
      prev.description.includes(`Remaining Unmet Gaps vs. ${topCandidateName}`)
        ? prev
        : { ...prev, description: `${prev.description.trim()}${note}`.trim() },
    );
    setMode("direct");
  }

  async function copyExport(exportMode: "markdown" | "json") {
    const text = exportMode === "markdown" ? exports.markdown : exports.specJson;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(exportMode);
      window.setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      setHandoffNotice("Clipboard access was blocked by the browser. Use Save instead.");
    }
  }

  function downloadExport(exportMode: "markdown" | "json") {
    const text = exportMode === "markdown" ? exports.markdown : exports.specJson;
    const ext = exportMode === "markdown" ? ".spec.md" : ".spec.json";
    const mime =
      exportMode === "markdown" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${exports.filenameBase}${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handlePublishHandoff() {
    if (draftStorageEnabled) {
      try {
        if (!window.sessionStorage) throw new Error("Unavailable");
        saveRequirementDraft({
          title: draft.title.trim(),
          description: draft.description.trim(),
          deliverable: draft.deliverable.trim(),
          acceptanceChecks: draft.acceptanceChecks.trim(),
          tags: exports.tags,
          visibility: "PUBLIC",
          bountyAmountCents: 0,
          requirements: draft.requirements,
        });
        router.push("/projects/new");
        return;
      } catch {
        // Leave the draft in the current tab if storage is unavailable.
      }
    }
    setHandoffNotice(
      "Copy or save your draft above, then transfer the fields to the posting form. This tab will stay open.",
    );
  }

  function scrollToSolutionsCheck() {
    document.getElementById("existing-solutions")?.scrollIntoView({ behavior: "smooth" });
  }

  function handleSelectMode(nextMode: "guide" | "direct") {
    if (nextMode === "guide") {
      const isUntouchedPreset = SPEC_BUILDER_PRESETS.some(
        (preset) => JSON.stringify(preset.draft) === JSON.stringify(draft),
      );
      const isFreshInterview =
        JSON.stringify(interviewAnswers) === JSON.stringify(createInitialInterviewAnswers());
      if (isUntouchedPreset && isFreshInterview && !candidates.length) {
        // Fresh guided drafts must never inherit sample preset criteria.
        setDraft(EMPTY_DRAFT);
        setResetVersion(v => v + 1);
      }
    }
    setMode(nextMode);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-4">
        <div
          role="tablist"
          aria-label="Spec builder entry mode"
          className="inline-flex rounded-xl border border-slate-800 bg-[#07090e] p-1 text-xs"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "guide"}
            onClick={() => handleSelectMode("guide")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-semibold transition ${
              mode === "guide"
                ? "bg-sky-400/15 text-sky-200 ring-1 ring-sky-400/40"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Compass size={14} aria-hidden="true" />
            Guide me
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "direct"}
            onClick={() => handleSelectMode("direct")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 font-semibold transition ${
              mode === "direct"
                ? "bg-sky-400/15 text-sky-200 ring-1 ring-sky-400/40"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <FileEdit size={14} aria-hidden="true" />
            I have a spec
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-slate-500">Examples:</span>
          {SPEC_BUILDER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setMode("direct");
                setDraft(preset.draft);
                setCandidates([]);
                setGroundedDiscovery(null);
                setInterviewAnswers(createInitialInterviewAnswers());
                setNewReqTitle("");
                setNewReqPriority("MUST_HAVE");
                setResetVersion((v) => v + 1);
                setHandoffNotice(null);
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setDraft(EMPTY_DRAFT);
              setInterviewAnswers(createInitialInterviewAnswers());
              setCandidates([]);
              setGroundedDiscovery(null);
              setNewReqTitle("");
              setNewReqPriority("MUST_HAVE");
              setResetVersion((v) => v + 1);
              setHandoffNotice(null);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0d111a] px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200"
          >
            <RotateCcw size={12} aria-hidden="true" />
            Reset
          </button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 lg:col-span-7">
          <div className={mode === "guide" ? "space-y-4" : "hidden"}>
            <GuidedInterviewPanel
              key={resetVersion}
              answers={interviewAnswers}
              onChange={handleInterviewChange}
              onSwitchToDirectEditor={() => setMode("direct")}
              onJumpToSolutionsCheck={scrollToSolutionsCheck}
              aiInterviewEnabled={aiInterviewEnabled}
              aiSpecProcessor={aiSpecProcessor}
              isProActive={isProActive}
              aiQuota={interviewQuota}
              onUpdateAiQuota={setInterviewQuota}
            />

            {interviewSynthesis.suggestedAdditions.length > 0 && (
              <section
                aria-label="Unconfirmed suggested additions"
                className="space-y-2.5 rounded-2xl border border-slate-800 bg-[#111725] p-5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Suggested Additions (Not Included Until You Confirm)
                  </h2>
                  <span className="text-[11px] text-slate-500">
                    Confirmed in spec: {draft.requirements.length}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {interviewSynthesis.suggestedAdditions.slice(0, 6).map((item) => (
                    <button
                      key={item.title}
                      type="button"
                      onClick={() =>
                        handleAcceptSuggestedAddition(item.title, item.isDealbreaker)
                      }
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-[#0d111a] px-2.5 py-1 text-left text-[11px] text-slate-300 hover:border-emerald-400/50 hover:text-emerald-200"
                    >
                      <Plus size={11} aria-hidden="true" />
                      <span>{item.title}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
          {mode === "direct" && (
            <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-5">
              <div className="space-y-1">
                <label htmlFor="sb-title" className="block text-xs font-semibold text-slate-200">
                  Project or Tool Title
                </label>
                <input
                  id="sb-title"
                  value={draft.title}
                  onChange={(e) => setDraft((prev) => ({ ...prev, title: e.target.value }))}
                  placeholder="e.g., Offline CSV diff viewer for large exports"
                  className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="sb-description" className="block text-xs font-semibold text-slate-200">
                  Problem &amp; Context
                </label>
                <textarea
                  id="sb-description"
                  rows={4}
                  value={draft.description}
                  onChange={(e) => setDraft((prev) => ({ ...prev, description: e.target.value }))}
                  placeholder="Who hits this problem? What breaks today, and what constraints matter (offline, privacy, platform)?"
                  className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="sb-deliverable" className="block text-xs font-semibold text-slate-200">
                  Desired Deliverable
                </label>
                <textarea
                  id="sb-deliverable"
                  rows={2}
                  value={draft.deliverable}
                  onChange={(e) => setDraft((prev) => ({ ...prev, deliverable: e.target.value }))}
                  placeholder="e.g., A working web app with source code, or a single-binary CLI with usage docs"
                  className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-200">
                    Confirmed Requirements ({draft.requirements.length})
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">
                    Exported as REQ-1, REQ-2, …
                  </span>
                </div>

                <div className="flex flex-wrap gap-2">
                  <input
                    aria-label="New requirement criterion"
                    value={newReqTitle}
                    onChange={(e) => setNewReqTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addRequirement();
                      }
                    }}
                    placeholder="Add a concrete requirement and press Enter..."
                    className="min-w-[200px] flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                  <select
                    aria-label="Requirement priority"
                    value={newReqPriority}
                    onChange={(e) =>
                      setNewReqPriority(
                        e.target.value === "NICE_TO_HAVE" ? "NICE_TO_HAVE" : "MUST_HAVE",
                      )
                    }
                    className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-200"
                  >
                    <option value="MUST_HAVE">Must-Have</option>
                    <option value="NICE_TO_HAVE">Nice-to-Have</option>
                  </select>
                  <button
                    type="button"
                    onClick={addRequirement}
                    className="inline-flex items-center gap-1 rounded-lg bg-sky-400/15 px-3 py-1.5 text-xs font-semibold text-sky-200 ring-1 ring-sky-400/40 hover:bg-sky-400/25"
                  >
                    <Plus size={13} aria-hidden="true" />
                    Add
                  </button>
                </div>

                {draft.requirements.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-slate-800 p-3 text-xs text-slate-500">
                    Add at least 3 Must-Have requirements—or switch to <strong>Guide me</strong> above for a
                    step-by-step interview.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {draft.requirements.map((req, idx) => (
                      <li
                        key={`${idx}-${req.title.slice(0, 20)}`}
                        className="flex items-start justify-between gap-2 rounded-lg border border-slate-800 bg-[#0d111a] px-3 py-2 text-xs"
                      >
                        <div className="flex items-start gap-2">
                          <span className="font-mono text-[10px] text-slate-500">REQ-{idx + 1}</span>
                          <button
                            type="button"
                            onClick={() => togglePriority(idx)}
                            title="Click to toggle Must-Have / Nice-to-Have"
                            className={`shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                              req.priority === "MUST_HAVE"
                                ? "bg-sky-400/15 text-sky-300"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {req.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                          </button>
                          <span className="text-slate-200">{req.title}</span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            aria-label={`Move requirement ${idx + 1} up`}
                            onClick={() => moveRequirement(idx, -1)}
                            className="text-slate-500 hover:text-sky-300 disabled:opacity-30"
                          >
                            <ArrowUp size={12} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === draft.requirements.length - 1}
                            aria-label={`Move requirement ${idx + 1} down`}
                            onClick={() => moveRequirement(idx, 1)}
                            className="text-slate-500 hover:text-sky-300 disabled:opacity-30"
                          >
                            <ArrowDown size={12} aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove requirement ${idx + 1}`}
                            onClick={() => removeRequirement(idx)}
                            className="text-slate-500 hover:text-rose-300"
                          >
                            <Trash2 size={13} aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="sb-tags" className="block text-xs font-semibold text-slate-200">
                    Topic Tags (comma-separated)
                  </label>
                  <input
                    id="sb-tags"
                    value={draft.tagsText}
                    onChange={(e) => setDraft((prev) => ({ ...prev, tagsText: e.target.value }))}
                    placeholder="cli, ai-agents, developer-tools"
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                </div>

                <div className="space-y-1">
                  <label htmlFor="sb-checks" className="block text-xs font-semibold text-slate-200">
                    Acceptance Check Commands (optional, one per line)
                  </label>
                  <textarea
                    id="sb-checks"
                    rows={2}
                    value={draft.acceptanceChecks}
                    onChange={(e) =>
                      setDraft((prev) => ({ ...prev, acceptanceChecks: e.target.value }))
                    }
                    placeholder={"pnpm typecheck\npnpm test"}
                    className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="space-y-4 lg:col-span-5">
          <section
            aria-label="Form completeness check"
            className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
                Form Completeness
              </h2>
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono text-xs font-bold ${
                  completeness.score >= 85
                    ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-300"
                    : completeness.score >= 55
                      ? "border-sky-400/40 bg-sky-400/15 text-sky-300"
                      : "border-amber-400/40 bg-amber-400/15 text-amber-300"
                }`}
              >
                {completeness.score}/{completeness.maxScore} · {completeness.grade}
              </span>
            </div>
            <p className="text-[11px] text-slate-400">
              Checks whether core form fields are filled in—not a substitute for verifying requirement quality.
            </p>
            <ul className="space-y-2 text-xs">
              {completeness.checks.map((check) => (
                <li key={check.id} className="flex items-start gap-2">
                  {check.passed ? (
                    <CheckCircle2
                      size={14}
                      className="mt-0.5 shrink-0 text-emerald-400"
                      aria-hidden="true"
                    />
                  ) : (
                    <Circle size={14} className="mt-0.5 shrink-0 text-slate-600" aria-hidden="true" />
                  )}
                  <div>
                    <div
                      className={
                        check.passed ? "font-medium text-slate-200" : "font-medium text-slate-400"
                      }
                    >
                      {check.label}
                    </div>
                    {!check.passed && <p className="text-[11px] text-slate-500">{check.hint}</p>}
                  </div>
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-label="Exported specification preview"
            className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[#07090e] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPreviewTab("markdown")}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    previewTab === "markdown"
                      ? "bg-slate-800 text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  AI Markdown (.md)
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab("json")}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    previewTab === "json"
                      ? "bg-slate-800 text-sky-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Portable JSON
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => copyExport(previewTab)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
                >
                  {copiedMode === previewTab ? (
                    <>
                      <Check size={12} className="text-emerald-400" aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={12} aria-hidden="true" />
                      Copy
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => downloadExport(previewTab)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
                >
                  <Download size={12} aria-hidden="true" />
                  Save
                </button>
              </div>
            </div>

            <pre className="max-h-72 overflow-auto rounded-xl border border-slate-800 bg-[#07090e] p-3 font-mono text-[11px] leading-relaxed text-slate-300">
              {previewTab === "markdown" ? exports.markdown : exports.specJson}
            </pre>

            <div className="space-y-2 rounded-xl border border-emerald-400/30 bg-emerald-400/5 p-3.5">
              <p className="text-xs font-semibold text-slate-100">
                Ready for community votes, clarifying Q&amp;A, or working solutions?
              </p>
              <p className="text-[11px] leading-relaxed text-slate-400">
                Check existing solutions below first—or publish this specification on {appName} for free
                (public or invite-only private) after your final review.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handlePublishHandoff}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-2 text-xs font-bold text-slate-950"
                >
                  {draftStorageEnabled ? "Review before publishing" : "How to publish this draft"}
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={scrollToSolutionsCheck}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-emerald-400/40"
                >
                  Check Existing Solutions
                </button>
                <Link
                  href="/explore"
                  className="rounded-lg border border-slate-800 bg-[#0d111a] px-3 py-2 text-xs font-medium text-slate-300 hover:text-slate-100"
                >
                  Browse live specs
                </Link>
              </div>
              {handoffNotice && (
                <div role="status" className="space-y-2 text-xs text-slate-200">
                  <p>{handoffNotice}</p>
                  <a
                    href="/projects/new"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block underline"
                  >
                    Open posting form in a new tab
                  </a>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>

      <ExistingSolutionsMatrix
        key={resetVersion}
        appName={appName}
        draft={draft}
        candidates={candidates}
        onChangeCandidates={setCandidates}
        seededToolNames={interviewSynthesis.seededToolNames}
        onFocusUnmetGaps={handleFocusUnmetGaps}
        aiDiscoveryEnabled={aiDiscoveryEnabled}
        aiDiscoveryProcessor={aiDiscoveryProcessor}
        isProActive={isProActive}
        discoveryQuota={discoveryQuota}
        sharedDiscoveryQuota={sharedDiscoveryQuota}
        groundedDiscovery={groundedDiscovery}
        onChangeGroundedDiscovery={setGroundedDiscovery}
        onUpdateQuota={updateDiscoveryQuota}
      />
    </div>
  );
}
