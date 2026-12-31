"use client";

import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Pencil,
  Plus,
  SkipForward,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { AdaptiveInterviewQuestion } from "@/lib/ai/discovery-providers";
import {
  IDEA_CATEGORY_PROFILES,
  INTERVIEW_STEPS,
  PRIMARY_TASK_OPTIONS,
  buildSuggestedRevisedTitle,
  findOverlappingAiConstraints,
  mergeOverlappingAiConstraints,
  resolveInterviewProfile,
  synthesizeInterviewSpec,
  type GuidedInterviewAnswers,
  type IdeaCategoryId,
  type InterviewStepId,
  type PricingConstraintMode,
} from "@/lib/guided-interview";
import {
  AI_TARGET_FIELD_LABELS,
  applyAiQuestionValue,
  clearAiQuestionAnswer,
  createEmptyAiQuestionState,
  currentAiQuestionState,
  isAiChipSelected,
  toggleSkipAiQuestion,
  type AiQuestionAnswerState,
  type ConflictResolution,
} from "@/lib/guided-interview-ai-answers";

interface QuotaBadge {
  remaining: number;
  limit: number;
  resetAt?: string;
}

interface GuidedInterviewPanelProps {
  answers: GuidedInterviewAnswers;
  onChange: (next: GuidedInterviewAnswers) => boolean;
  onSwitchToDirectEditor: () => void;
  onJumpToSolutionsCheck: () => void;
  aiInterviewEnabled?: boolean;
  aiSpecProcessor?: string;
  isProActive?: boolean;
  aiQuota?: QuotaBadge | null;
  onUpdateAiQuota?: (next: QuotaBadge | null) => void;
}

function formatResetTimestamp(resetAt: string): string {
  try {
    return new Date(resetAt).toLocaleString(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZoneName: "short",
    });
  } catch {
    return resetAt;
  }
}

const PRICING_CHIPS = [
  "Free / open-source",
  "One-time purchase under $30",
  "Up to $30/year subscription",
  "Self-hostable",
];

interface PendingConflict {
  questionId: string;
  existingValue: string;
  incomingValue: string;
  destinationLabel: string;
}

export function GuidedInterviewPanel({
  answers,
  onChange,
  onSwitchToDirectEditor,
  onJumpToSolutionsCheck,
  aiInterviewEnabled = false,
  aiSpecProcessor,
  isProActive = false,
  aiQuota: liftedAiQuota,
  onUpdateAiQuota,
}: GuidedInterviewPanelProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [customCap, setCustomCap] = useState("");
  const [customConstraint, setCustomConstraint] = useState("");
  const [customNice, setCustomNice] = useState("");
  const [customTagInput, setCustomTagInput] = useState("");

  // Optional AI follow-up state (cleared completely when parent remounts on Reset)
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [localAiQuota, setLocalAiQuota] = useState<QuotaBadge | null>(null);
  const aiQuota = onUpdateAiQuota ? (liftedAiQuota ?? null) : localAiQuota;
  const setAiQuota = onUpdateAiQuota ?? setLocalAiQuota;
  const [aiQuestions, setAiQuestions] = useState<AdaptiveInterviewQuestion[]>([]);
  const [aiStates, setAiStates] = useState<Record<string, AiQuestionAnswerState>>({});
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [aiCustomDrafts, setAiCustomDrafts] = useState<Record<string, string>>({});
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null);

  const currentStep = INTERVIEW_STEPS[stepIndex] ?? INTERVIEW_STEPS[0];
  const profile = resolveInterviewProfile(answers);
  const synthesis = synthesizeInterviewSpec(answers);
  const suggestedTitle = buildSuggestedRevisedTitle(answers);

  async function handleRequestAiQuestions() {
    setAiLoading(true);
    setAiError(null);
    setPendingConflict(null);
    try {
      const res = await fetch("/api/ai/interview-questions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          idea: answers.idea,
          categoryLabel: profile.label,
          existingTools: answers.existingToolsRaw
            .split(/[\n,;]+/)
            .map((s) => s.trim())
            .filter(Boolean),
          currentRequirements: [
            ...answers.confirmedCapabilities,
            ...answers.confirmedConstraints,
          ],
          visibility: "PUBLIC",
        }),
      });
      const json = (await res.json()) as {
        questions?: AdaptiveInterviewQuestion[];
        quota?: { remaining: number; limit: number; resetAt?: string };
        error?: string;
      };
      if (json.quota && typeof json.quota.remaining === "number" && typeof json.quota.limit === "number") {
        setAiQuota(json.quota);
      }
      if (!res.ok || !json.questions) {
        setAiError(json.error ?? "Could not generate adaptive follow-up questions.");
        return;
      }
      setAiQuestions(json.questions);
      setAiStates({});
      setAiCustomDrafts({});
      setEditing({});
      setPendingConflict(null);
    } catch {
      setAiError("Network error while requesting adaptive AI follow-up questions.");
    } finally {
      setAiLoading(false);
    }
  }

  function getQuestionState(questionId: string): AiQuestionAnswerState {
    return aiStates[questionId] ?? createEmptyAiQuestionState();
  }

  function handleApplyAiValue(
    q: AdaptiveInterviewQuestion,
    value: string,
    conflictResolution?: ConflictResolution,
    custom = false,
  ) {
    const trimmed = value.trim();
    if (trimmed.length < 2) return;
    const currentState = getQuestionState(q.id);
    const result = applyAiQuestionValue({
      answers,
      question: q,
      state: currentState,
      value: trimmed,
      conflictResolution,
      editing: custom ? editing[q.id] : undefined,
    });
    if (result.status === "conflict") {
      setPendingConflict({
        questionId: q.id,
        existingValue: result.existingValue,
        incomingValue: result.incomingValue,
        destinationLabel: result.destinationLabel,
      });
      return;
    }
    if (result.nextAnswers !== answers && !onChange({
      ...result.nextAnswers,
      skippedSteps: result.nextAnswers.skippedSteps.filter((s) => s !== currentStep.id),
    })) return;
    setAiStates(prev => ({ ...prev, [q.id]: result.nextState }));
    setPendingConflict(null);
    if (result.nextAnswers !== answers && (custom || conflictResolution || editing[q.id])) {
      resetEditor(q.id);
    }
  }

  function resetEditor(id: string) {
    setEditing(prev => ({ ...prev, [id]: "" }));
    setAiCustomDrafts(prev => ({ ...prev, [id]: "" }));
  }

  function handleClearAiAnswer(q: AdaptiveInterviewQuestion, skip = false) {
    const transition = skip ? toggleSkipAiQuestion : clearAiQuestionAnswer;
    const result = transition({ answers, question: q, state: getQuestionState(q.id) });
    if (result.nextAnswers !== answers && !onChange(result.nextAnswers)) return;
    setPendingConflict(null);
    resetEditor(q.id);
    setAiStates(prev => ({ ...prev, [q.id]: result.nextState }));
  }

  function handleEditAiAnswer(q: AdaptiveInterviewQuestion, value: string) {
    setPendingConflict(null);
    setEditing(prev => ({ ...prev, [q.id]: value }));
    setAiCustomDrafts(prev => ({ ...prev, [q.id]: value }));
    requestAnimationFrame(() => {
      const input = document.getElementById(`ai-custom-${q.id}`);
      if (input instanceof HTMLInputElement) {
        input.focus();
        input.select();
      }
    });
  }

  function updateField<K extends keyof GuidedInterviewAnswers>(
    key: K,
    value: GuidedInterviewAnswers[K],
  ) {
    onChange({
      ...answers,
      [key]: value,
      skippedSteps: answers.skippedSteps.filter((s) => s !== currentStep.id),
    });
  }

  function toggleStringItem(
    key: "primaryTasks" | "confirmedCapabilities" | "confirmedConstraints" | "customNiceToHaves",
    value: string,
  ) {
    const trimmed = value.trim();
    if (trimmed.length < 3) return;
    const current = answers[key];
    const exists = current.some((item) => item.toLowerCase() === trimmed.toLowerCase());
    const next = exists
      ? current.filter((item) => item.toLowerCase() !== trimmed.toLowerCase())
      : [...current, trimmed];
    updateField(key, next);
  }

  function toggleReviewedTag(tag: string) {
    const normalized = tag.trim().toLowerCase();
    if (!normalized) return;
    const exists = activeTags.some((t) => t.toLowerCase() === normalized);
    const next = exists
      ? activeTags.filter((t) => t.toLowerCase() !== normalized)
      : [...activeTags, normalized].slice(0, 5);
    updateField("selectedTags", next);
  }

  function handleSkipStep() {
    const skipped: InterviewStepId[] = answers.skippedSteps.includes(currentStep.id)
      ? answers.skippedSteps
      : [...answers.skippedSteps, currentStep.id];
    onChange({ ...answers, skippedSteps: skipped });
    if (stepIndex < INTERVIEW_STEPS.length - 1) {
      setStepIndex((i) => i + 1);
    }
  }

  function hasStepAnswer(stepId: InterviewStepId): boolean {
    switch (stepId) {
      case "idea":
        return answers.idea.trim().length > 0;
      case "users":
        return (
          answers.platformContext.trim().length > 0 ||
          answers.primaryTasks.length > 0 ||
          answers.targetUsers.trim().length > 0 ||
          answers.problemContext.trim().length > 0
        );
      case "existing":
        return (
          answers.existingToolsRaw.trim().length > 0 ||
          answers.existingShortcomings.trim().length > 0
        );
      case "capabilities":
        return answers.confirmedCapabilities.length > 0;
      case "constraints":
        return answers.confirmedConstraints.length > 0;
      case "deliverable":
        return (
          answers.deliverableFormat.trim().length > 0 ||
          answers.pricingPreference.trim().length > 0 ||
          answers.manualVerificationScenario.trim().length > 0 ||
          answers.customNiceToHaves.length > 0
        );
    }
  }

  const activeTags =
    answers.selectedTags ??
    synthesis.draft.tagsText
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);

  return (
    <section
      aria-label="Guided requirements interview"
      className="space-y-5 rounded-2xl border border-slate-800 bg-[#111725] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2">
          <Sparkles size={14} className="text-sky-300" aria-hidden="true" />
          <span className="font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
            Guided Interview · Step {stepIndex + 1} of {INTERVIEW_STEPS.length}
          </span>
        </div>
        <div className="flex items-center gap-2 text-[11px] text-slate-400">
          <label htmlFor="gi-category" className="sr-only">
            Idea category
          </label>
          <select
            id="gi-category"
            value={answers.categoryOverride ?? profile.id}
            onChange={(e) =>
              onChange({
                ...answers,
                categoryOverride: e.target.value as IdeaCategoryId,
              })
            }
            className="rounded-md border border-slate-700 bg-[#07090e] px-2 py-1 text-[11px] text-slate-200"
          >
            {Object.values(IDEA_CATEGORY_PROFILES).map((p) => (
              <option key={p.id} value={p.id}>
                Context: {p.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <nav aria-label="Interview steps" className="flex flex-wrap gap-1.5">
        {INTERVIEW_STEPS.map((step, idx) => {
          const active = idx === stepIndex;
          const answered = hasStepAnswer(step.id);
          const skipped = answers.skippedSteps.includes(step.id);
          return (
            <button
              key={step.id}
              type="button"
              onClick={() => setStepIndex(idx)}
              aria-current={active ? "step" : undefined}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 font-mono text-[11px] transition ${
                active
                  ? "border-sky-400/60 bg-sky-400/15 font-semibold text-sky-200"
                  : answered
                    ? "border-emerald-400/35 bg-emerald-400/10 text-emerald-300 hover:border-emerald-400/60"
                    : skipped
                      ? "border-slate-800 bg-[#0d111a] text-slate-500 hover:text-slate-300"
                      : "border-slate-800 bg-[#0d111a] text-slate-400 hover:border-slate-700 hover:text-slate-200"
              }`}
            >
              {answered && !active && <Check size={10} aria-hidden="true" />}
              <span>{step.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      <div className="space-y-3">
        <div className="space-y-1">
          <h2 className="text-lg font-bold text-slate-100">{currentStep.question}</h2>
          <p className="text-xs leading-relaxed text-slate-400">{currentStep.helper}</p>
        </div>

        {currentStep.id === "idea" && (
          <div className="space-y-3">
            <label htmlFor="gi-idea" className="sr-only">
              Plain-language idea description
            </label>
            <textarea
              id="gi-idea"
              rows={4}
              value={answers.idea}
              onChange={(e) => updateField("idea", e.target.value)}
              placeholder="e.g., A quiet offline writing workspace to organize long chapters, research notes, and outlines without AI features..."
              className="w-full rounded-xl border border-slate-700 bg-[#07090e] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <p className="text-[11px] text-slate-500">
              Detected context: <span className="font-semibold text-slate-300">{profile.label}</span> (you can
              change this above at any time).
            </p>
            {aiInterviewEnabled && (
              <div className="space-y-3 rounded-xl border border-sky-400/25 bg-sky-400/5 p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] leading-relaxed text-slate-300">
                    Optional: ask{" "}
                    <strong>{aiSpecProcessor ?? "AI"}</strong> for 3–4 requester-focused follow-up questions
                    (1 batched call, uses Pro spec allowance). Shares your idea, category, tools, and confirmed
                    criteria. Keep sensitive details out.
                  </span>
                  <button
                    type="button"
                    disabled={
                      aiLoading ||
                      answers.idea.trim().length < 10 ||
                      (aiQuota !== null && aiQuota.remaining === 0)
                    }
                    onClick={handleRequestAiQuestions}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-400/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-400/25 disabled:opacity-50"
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    {aiLoading
                      ? "Generating..."
                      : aiQuota !== null && aiQuota.remaining === 0
                        ? "Allowance Used (0 left)"
                        : isProActive
                          ? "Tailored AI Follow-Ups"
                          : "Tailored AI Follow-Ups (Pro)"}
                  </button>
                </div>
                {aiError && (
                  <p role="alert" className="text-[11px] text-rose-300">
                    {aiError}
                  </p>
                )}
                {aiQuota && (
                  <p role="status" className="text-[11px] text-slate-400">
                    AI Spec Assistant allowance:{" "}
                    <strong className="text-slate-200">
                      {aiQuota.remaining} of {aiQuota.limit}
                    </strong>{" "}
                    remaining in this 30-day window
                    {aiQuota.resetAt ? ` · Next slot resets ${formatResetTimestamp(aiQuota.resetAt)}` : ""}.
                  </p>
                )}
                {aiQuestions.length > 0 && (
                  <div className="space-y-3 pt-1">
                    {aiQuestions.map((q) => {
                      const qState = currentAiQuestionState(answers, q, getQuestionState(q.id));
                      const customText = aiCustomDrafts[q.id] ?? "";
                      const destinationLabel = AI_TARGET_FIELD_LABELS[q.targetField];
                      const hasConflict = pendingConflict?.questionId === q.id;
                      return (
                        <div
                          key={q.id}
                          className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0d111a] p-3 text-xs"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="space-y-0.5">
                              <div className="font-semibold text-slate-100">{q.question}</div>
                              <p className="text-[11px] text-slate-400">{q.rationale}</p>
                            </div>
                            <span className="shrink-0 rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                              {destinationLabel} · {q.selectionMode === "single" ? "Single choice" : "Multi-select"}
                            </span>
                          </div>

                          <div
                            role="group"
                            aria-label={`Options for ${q.question}`}
                            className="flex flex-wrap gap-1.5"
                          >
                            {q.suggestedChips.map((chip) => {
                              const selected = isAiChipSelected(answers, q, qState, chip);
                              return (
                                <button
                                  key={chip}
                                  type="button"
                                  aria-pressed={selected}
                                  onClick={() => handleApplyAiValue(q, chip)}
                                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                                    selected
                                      ? "border-emerald-400/60 bg-emerald-400/15 font-semibold text-emerald-200"
                                      : "border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
                                  }`}
                                >
                                  {selected ? (
                                    <Check size={12} className="shrink-0" aria-hidden="true" />
                                  ) : (
                                    <Plus size={12} className="shrink-0 text-slate-400" aria-hidden="true" />
                                  )}
                                  <span>{chip}</span>
                                </button>
                              );
                            })}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              id={`ai-custom-${q.id}`}
                              aria-label={`Custom answer for ${q.question}`}
                              value={customText}
                              onChange={(e) =>
                                setAiCustomDrafts((prev) => ({ ...prev, [q.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  if (customText.trim().length >= 2) {
                                    handleApplyAiValue(q, customText, undefined, true);
                                  }
                                }
                              }}
                              placeholder={`Write your own ${destinationLabel.toLowerCase()} answer...`}
                              className="min-w-[180px] flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={customText.trim().length < 2}
                              onClick={() => {
                                handleApplyAiValue(q, customText, undefined, true);
                              }}
                              className="rounded-lg border border-sky-400/40 bg-sky-400/15 px-2.5 py-1.5 text-xs font-semibold text-sky-200 hover:bg-sky-400/25 disabled:opacity-40"
                            >
                              {editing[q.id] ? "Save edit" : "Apply"}
                            </button>
                            {editing[q.id] && (
                              <button type="button" onClick={() => resetEditor(q.id)}>Cancel edit</button>
                            )}
                            <button
                              type="button"
                              aria-pressed={qState.skipped}
                              onClick={() => handleClearAiAnswer(q, true)}
                              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                                qState.skipped
                                  ? "border-amber-400/50 bg-amber-400/15 text-amber-200"
                                  : "border-slate-700 bg-slate-900 text-slate-300 hover:border-slate-600"
                              }`}
                            >
                              <SkipForward size={11} aria-hidden="true" />
                              {qState.skipped ? "Skipped / Unsure" : "Skip / Unsure"}
                            </button>
                          </div>

                          {hasConflict && pendingConflict && (
                            <div
                              role="alert"
                              className="space-y-2 rounded-lg border border-amber-400/45 bg-amber-400/10 p-2.5 text-xs text-amber-200"
                            >
                              <p>
                                <strong>{pendingConflict.destinationLabel}</strong> already contains:{" "}
                                <em>&ldquo;{pendingConflict.existingValue}&rdquo;</em>. Replace with{" "}
                                <em>&ldquo;{pendingConflict.incomingValue}&rdquo;</em>?
                              </p>
                              <div className="flex flex-wrap gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleApplyAiValue(q, pendingConflict.incomingValue, "replace")
                                  }
                                  className="rounded-md bg-sky-400 px-2.5 py-1 text-xs font-bold text-slate-950"
                                >
                                  Replace
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleApplyAiValue(q, pendingConflict.incomingValue, "append")
                                  }
                                  className="rounded-md border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200"
                                >
                                  Append
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setPendingConflict(null)}
                                  className="rounded-md border border-slate-700 px-2.5 py-1 text-xs text-slate-300"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          )}

                          <div
                            aria-live="polite"
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#07090e] px-2.5 py-1.5 text-[11px]"
                          >
                            <div className="space-y-0.5">
                              <div>
                                <span className="font-semibold text-slate-400">Current answer: </span>
                                {qState.skipped ? (
                                  <span className="font-medium text-amber-200">Skipped / Unsure</span>
                                ) : qState.selectedValues.length > 0 ? (
                                  <span className="font-medium text-emerald-200">
                                    {qState.selectedValues.join(" · ")}
                                  </span>
                                ) : (
                                  <span className="text-slate-500">Not answered yet</span>
                                )}
                              </div>
                              {qState.lastEffect && (
                                <div className="text-sky-300">Spec update: {qState.lastEffect}</div>
                              )}
                            </div>

                            {(qState.selectedValues.length > 0 || qState.skipped) && (
                              <div className="flex flex-wrap items-center gap-1.5">
                                {qState.selectedValues.map(value => (
                                  <button
                                    key={value}
                                    type="button"
                                    aria-label={`Edit ${value}`}
                                    onClick={() => handleEditAiAnswer(q, value)}
                                    className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-200 hover:border-sky-400/50"
                                  >
                                    <Pencil size={10} aria-hidden="true" />
                                    {qState.selectedValues.length > 1 ? `Edit ${value}` : "Edit"}
                                  </button>
                                ))}
                                <button
                                  type="button"
                                  onClick={() => handleClearAiAnswer(q)}
                                  className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-medium text-rose-300 hover:border-rose-400/50"
                                >
                                  <Trash2 size={10} aria-hidden="true" />
                                  Clear
                                </button>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {currentStep.id === "users" && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="gi-platform" className="block text-xs font-semibold text-slate-200">
                Where will you use this, and what device or input matters?
              </label>
              <input
                id="gi-platform"
                value={answers.platformContext}
                onChange={(e) => updateField("platformContext", e.target.value)}
                placeholder="e.g., iPad with Apple Pencil, macOS desktop with keyboard, or mobile web browser"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-slate-200">
                What do you need to do first with this tool? (select all that apply)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {PRIMARY_TASK_OPTIONS.map((task) => {
                  const selected = answers.primaryTasks.some(
                    (t) => t.toLowerCase() === task.toLowerCase(),
                  );
                  return (
                    <button
                      key={task}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleStringItem("primaryTasks", task)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
                        selected
                          ? "border-emerald-400/50 bg-emerald-400/15 font-semibold text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                      }`}
                    >
                      {selected ? <Check size={10} aria-hidden="true" /> : <Plus size={10} aria-hidden="true" />}
                      <span>{task}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="gi-users" className="block text-xs font-semibold text-slate-200">
                Intended users
              </label>
              <input
                id="gi-users"
                value={answers.targetUsers}
                onChange={(e) => updateField("targetUsers", e.target.value)}
                placeholder="Who will use this day to day?"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {profile.suggestedUsers.map((suggestion) => {
                  const selected =
                    answers.targetUsers.trim().toLowerCase() === suggestion.toLowerCase();
                  return (
                    <button
                      key={suggestion}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updateField("targetUsers", selected ? "" : suggestion)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
                        selected
                          ? "border-emerald-400/50 bg-emerald-400/15 font-semibold text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                      }`}
                    >
                      {selected ? <Check size={10} aria-hidden="true" /> : <Plus size={10} aria-hidden="true" />}
                      <span>{suggestion}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="gi-problem" className="block text-xs font-semibold text-slate-200">
                What&apos;s frustrating or broken today?
              </label>
              <textarea
                id="gi-problem"
                rows={3}
                value={answers.problemContext}
                onChange={(e) => updateField("problemContext", e.target.value)}
                placeholder="Describe the workflow friction, wasted time, or gap you keep running into..."
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>
        )}

        {currentStep.id === "existing" && (
          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="gi-existing-tools" className="block text-xs font-semibold text-slate-200">
                Existing apps or tools you&apos;ve tried or considered (comma-separated)
              </label>
              <input
                id="gi-existing-tools"
                value={answers.existingToolsRaw}
                onChange={(e) => updateField("existingToolsRaw", e.target.value)}
                placeholder="e.g., Scrivener, Obsidian, Apple Notes"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500">
                Any tools listed here are seeded as references in the Existing Solutions Matrix below, and web
                discovery prioritizes finding genuinely new leads outside this list.
              </p>
            </div>

            <div className="space-y-1">
              <label htmlFor="gi-shortcomings" className="block text-xs font-semibold text-slate-200">
                What changed, where did they fall short, or what old projects do you need to keep editing?
              </label>
              <textarea
                id="gi-shortcomings"
                rows={3}
                value={answers.existingShortcomings}
                onChange={(e) => updateField("existingShortcomings", e.target.value)}
                placeholder="e.g., Need to reopen legacy files with editable structure, avoid subscription lock-in, or simplify a cluttered workspace..."
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>
        )}

        {currentStep.id === "capabilities" && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-mono uppercase tracking-wider text-slate-400">
                  Suggested for {profile.label} (click to confirm)
                </span>
                <span className="text-slate-500">Unpicked items stay outside your spec</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {profile.suggestedCapabilities.map((cap) => {
                  const selected = answers.confirmedCapabilities.some(
                    (c) => c.toLowerCase() === cap.toLowerCase(),
                  );
                  return (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => toggleStringItem("confirmedCapabilities", cap)}
                      aria-pressed={selected}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                        selected
                          ? "border-emerald-400/50 bg-emerald-400/15 font-medium text-emerald-200"
                          : "border-slate-700 bg-[#0d111a] text-slate-300 hover:border-sky-400/50"
                      }`}
                    >
                      {selected ? (
                        <Check size={12} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <Plus size={12} className="shrink-0 text-slate-500" aria-hidden="true" />
                      )}
                      <span>{cap}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {synthesis.conditionalPrompts
              .filter((p) => p.suggestions.some((s) => s.target === "capabilities"))
              .map((cp) => (
                <div
                  key={cp.id}
                  className="space-y-2 rounded-xl border border-sky-400/25 bg-sky-400/5 p-3 text-xs"
                >
                  <div className="font-semibold text-sky-200">{cp.title}</div>
                  <p className="text-[11px] text-slate-400">{cp.prompt}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {cp.suggestions
                      .filter((s) => s.target === "capabilities")
                      .map((s) => {
                        const selected = answers.confirmedCapabilities.some(
                          (c) => c.toLowerCase() === s.label.toLowerCase(),
                        );
                        return (
                          <button
                            key={s.label}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleStringItem("confirmedCapabilities", s.label)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-left text-[11px] ${
                              selected
                                ? "border-emerald-400/50 bg-emerald-400/15 font-semibold text-emerald-200"
                                : "border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400/50"
                            }`}
                          >
                            {selected ? <Check size={11} aria-hidden="true" /> : <Plus size={11} aria-hidden="true" />}
                            <span>{s.label}</span>
                          </button>
                        );
                      })}
                  </div>
                </div>
              ))}

            <div className="flex gap-2">
              <input
                aria-label="Add custom must-have capability"
                value={customCap}
                onChange={(e) => setCustomCap(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (customCap.trim().length >= 3) {
                      toggleStringItem("confirmedCapabilities", customCap);
                      setCustomCap("");
                    }
                  }
                }}
                placeholder="Add your own Must-Have capability and press Enter..."
                className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (customCap.trim().length >= 3) {
                    toggleStringItem("confirmedCapabilities", customCap);
                    setCustomCap("");
                  }
                }}
                className="rounded-lg bg-sky-400/15 px-3 py-1.5 text-xs font-semibold text-sky-200 ring-1 ring-sky-400/40 hover:bg-sky-400/25"
              >
                Add
              </button>
            </div>

            {answers.confirmedCapabilities.length > 0 && (
              <div className="space-y-1.5 pt-1">
                <div className="font-mono text-[10px] uppercase tracking-wider text-emerald-300">
                  Confirmed Must-Have Capabilities ({answers.confirmedCapabilities.length})
                </div>
                <ul className="space-y-1">
                  {answers.confirmedCapabilities.map((item) => (
                    <li
                      key={item}
                      className="flex items-center justify-between gap-2 rounded-lg border border-emerald-400/25 bg-emerald-400/5 px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <span>{item}</span>
                      <button
                        type="button"
                        aria-label={`Remove capability ${item}`}
                        onClick={() => toggleStringItem("confirmedCapabilities", item)}
                        className="text-slate-500 hover:text-rose-300"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {currentStep.id === "constraints" && (
          <div className="space-y-3">
            <div className="space-y-1.5">
              <span className="font-mono text-[11px] uppercase tracking-wider text-slate-400">
                Common Dealbreakers (click to confirm as Must-Have)
              </span>
              <div className="flex flex-wrap gap-1.5">
                {profile.suggestedConstraints.map((con) => {
                  const selected = answers.confirmedConstraints.some(
                    (c) => c.toLowerCase() === con.toLowerCase(),
                  );
                  return (
                    <button
                      key={con}
                      type="button"
                      onClick={() => toggleStringItem("confirmedConstraints", con)}
                      aria-pressed={selected}
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                        selected
                          ? "border-amber-400/50 bg-amber-400/15 font-medium text-amber-200"
                          : "border-slate-700 bg-[#0d111a] text-slate-300 hover:border-amber-400/45"
                      }`}
                    >
                      {selected ? (
                        <Check size={12} className="shrink-0" aria-hidden="true" />
                      ) : (
                        <Plus size={12} className="shrink-0 text-slate-500" aria-hidden="true" />
                      )}
                      <span>{con}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {synthesis.conditionalPrompts
              .filter((p) => p.suggestions.some((s) => s.target === "constraints"))
              .map((cp) => (
                <div
                  key={cp.id}
                  className="space-y-2 rounded-xl border border-amber-400/25 bg-amber-400/5 p-3 text-xs"
                >
                  <div className="font-semibold text-amber-200">{cp.title}</div>
                  <p className="text-[11px] text-slate-400">{cp.prompt}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {cp.suggestions
                      .filter((s) => s.target === "constraints")
                      .map((s) => {
                        const selected = answers.confirmedConstraints.some(
                          (c) => c.toLowerCase() === s.label.toLowerCase(),
                        );
                        return (
                          <button
                            key={s.label}
                            type="button"
                            aria-pressed={selected}
                            onClick={() => toggleStringItem("confirmedConstraints", s.label)}
                            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-left text-[11px] ${
                              selected
                                ? "border-amber-400/50 bg-amber-400/15 font-semibold text-amber-200"
                                : "border-slate-700 bg-slate-900 text-slate-200 hover:border-amber-400/50"
                            }`}
                          >
                            {selected ? <Check size={11} aria-hidden="true" /> : <Plus size={11} aria-hidden="true" />}
                            <span>{s.label}</span>
                          </button>
                        );
                      })}
                  </div>
                </div>
              ))}

            <div className="flex gap-2">
              <input
                aria-label="Add custom constraint or dealbreaker"
                value={customConstraint}
                onChange={(e) => setCustomConstraint(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    if (customConstraint.trim().length >= 3) {
                      toggleStringItem("confirmedConstraints", customConstraint);
                      setCustomConstraint("");
                    }
                  }
                }}
                placeholder="Add a custom dealbreaker (e.g., Must open legacy files without cloud sync)..."
                className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  if (customConstraint.trim().length >= 3) {
                    toggleStringItem("confirmedConstraints", customConstraint);
                    setCustomConstraint("");
                  }
                }}
                className="rounded-lg bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-200 ring-1 ring-amber-400/40 hover:bg-amber-400/25"
              >
                Add
              </button>
            </div>

            {answers.confirmedConstraints.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {(() => {
                  const overlapping = findOverlappingAiConstraints(answers.confirmedConstraints);
                  if (overlapping.length < 2) return null;
                  const merged = mergeOverlappingAiConstraints(answers.confirmedConstraints);
                  const kept = overlapping.find((item) => merged.includes(item)) ?? overlapping[0];
                  return (
                    <div
                      role="status"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-400/35 bg-sky-400/10 px-3 py-2 text-[11px] text-sky-100"
                    >
                      <span>
                        {overlapping.length} AI rules overlap — keep the stricter requirement{" "}
                        <strong className="text-sky-200">&ldquo;{kept}&rdquo;</strong> and remove the duplicate?
                      </span>
                      <button
                        type="button"
                        onClick={() => updateField("confirmedConstraints", merged)}
                        className="shrink-0 rounded-md border border-sky-400/50 bg-sky-400/20 px-2.5 py-1 text-[11px] font-semibold text-sky-100 hover:bg-sky-400/30"
                      >
                        Merge AI rules
                      </button>
                    </div>
                  );
                })()}
                <div className="font-mono text-[10px] uppercase tracking-wider text-amber-300">
                  Confirmed Dealbreakers ({answers.confirmedConstraints.length})
                </div>
                <ul className="space-y-1">
                  {answers.confirmedConstraints.map((item) => (
                    <li
                      key={item}
                      className="flex items-center justify-between gap-2 rounded-lg border border-amber-400/25 bg-amber-400/5 px-2.5 py-1.5 text-xs text-slate-200"
                    >
                      <span>{item}</span>
                      <button
                        type="button"
                        aria-label={`Remove constraint ${item}`}
                        onClick={() => toggleStringItem("confirmedConstraints", item)}
                        className="text-slate-500 hover:text-rose-300"
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {currentStep.id === "deliverable" && (
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <label htmlFor="gi-deliverable" className="block text-xs font-semibold text-slate-200">
                Expected deliverable
              </label>
              <input
                id="gi-deliverable"
                value={answers.deliverableFormat}
                onChange={(e) => updateField("deliverableFormat", e.target.value)}
                placeholder="e.g., Working web app with live demo link, native tablet app, or open-source CLI"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {profile.suggestedDeliverables.map((deliv) => {
                  const selected =
                    answers.deliverableFormat.trim().toLowerCase() === deliv.toLowerCase();
                  return (
                    <button
                      key={deliv}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updateField("deliverableFormat", selected ? "" : deliv)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] transition ${
                        selected
                          ? "border-emerald-400/50 bg-emerald-400/15 font-semibold text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                      }`}
                    >
                      {selected ? <Check size={10} aria-hidden="true" /> : <Plus size={10} aria-hidden="true" />}
                      <span>{deliv}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="gi-pricing" className="block text-xs font-semibold text-slate-200">
                Budget / willing-to-pay preference (optional — recorded once, separate from deliverable)
              </label>
              <div className="grid gap-2 sm:grid-cols-3">
                <input
                  id="gi-pricing"
                  value={answers.pricingPreference}
                  onChange={(e) => updateField("pricingPreference", e.target.value)}
                  placeholder="e.g., One-time under $30 or ~$30/year"
                  className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none sm:col-span-2"
                />
                <select
                  aria-label="Whether budget is a target or a hard ceiling"
                  value={answers.pricingMode}
                  onChange={(e) => updateField("pricingMode", e.target.value as PricingConstraintMode)}
                  className="rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-200"
                >
                  <option value="">Preference type…</option>
                  <option value="target">Target (flexible)</option>
                  <option value="ceiling">Hard ceiling</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {PRICING_CHIPS.map((chip) => {
                  const selected =
                    answers.pricingPreference.trim().toLowerCase() === chip.toLowerCase();
                  return (
                    <button
                      key={chip}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => updateField("pricingPreference", selected ? "" : chip)}
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
                        selected
                          ? "border-emerald-400/50 bg-emerald-400/15 font-semibold text-emerald-200"
                          : "border-slate-700 bg-slate-900 text-slate-300 hover:border-sky-400/50"
                      }`}
                    >
                      {selected && <Check size={10} aria-hidden="true" />}
                      <span>{chip}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="gi-manual-verify" className="block text-xs font-semibold text-slate-200">
                How would you test a replacement on one real task? (optional, non-technical friendly)
              </label>
              <textarea
                id="gi-manual-verify"
                rows={2}
                value={answers.manualVerificationScenario}
                onChange={(e) => updateField("manualVerificationScenario", e.target.value)}
                placeholder="e.g., Open a copy of an old project file, edit content, save, and reopen cleanly without losing structure."
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>

            <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0d111a] p-3">
              <div className="space-y-1">
                <label htmlFor="gi-title-review" className="block text-xs font-semibold text-slate-200">
                  Review specification title
                </label>
                <input
                  id="gi-title-review"
                  value={answers.customTitle || synthesis.draft.title}
                  onChange={(e) => updateField("customTitle", e.target.value)}
                  placeholder="Clear, capability-focused title"
                  className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                />
                {suggestedTitle &&
                  suggestedTitle.toLowerCase() !== (answers.customTitle || synthesis.draft.title).toLowerCase() && (
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-slate-400">
                      <span>
                        Suggested capability-focused title:{" "}
                        <strong className="text-slate-200">{suggestedTitle}</strong>
                      </span>
                      <button
                        type="button"
                        onClick={() => updateField("customTitle", suggestedTitle)}
                        className="rounded border border-sky-400/40 bg-sky-400/10 px-2 py-0.5 text-[11px] font-semibold text-sky-200 hover:bg-sky-400/20"
                      >
                        Use suggestion
                      </button>
                    </div>
                  )}
              </div>

              <div className="space-y-1.5 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                  <span className="font-semibold text-slate-200">
                    Review topic tags (discovery only — never treated as hard exclusions)
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Array.from(new Set([...synthesis.suggestedTags, ...activeTags])).map((tag) => {
                    const selected = activeTags.some((t) => t.toLowerCase() === tag.toLowerCase());
                    return (
                      <button
                        key={tag}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => toggleReviewedTag(tag)}
                        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] ${
                          selected
                            ? "border-sky-400/50 bg-sky-400/15 font-semibold text-sky-200"
                            : "border-slate-700 bg-slate-900 text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {selected ? <Check size={10} aria-hidden="true" /> : <Plus size={10} aria-hidden="true" />}
                        <span>#{tag}</span>
                      </button>
                    );
                  })}
                </div>
                <div className="flex gap-2">
                  <input
                    aria-label="Add custom topic tag"
                    value={customTagInput}
                    onChange={(e) => setCustomTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        if (customTagInput.trim().length >= 2) {
                          toggleReviewedTag(customTagInput.trim().replace(/^#/, ""));
                          setCustomTagInput("");
                        }
                      }
                    }}
                    placeholder="Add custom tag..."
                    className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      if (customTagInput.trim().length >= 2) {
                        toggleReviewedTag(customTagInput.trim().replace(/^#/, ""));
                        setCustomTagInput("");
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
                  >
                    Add Tag
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="gi-nice" className="block text-xs font-semibold text-slate-200">
                Optional Nice-to-Have criteria
              </label>
              <div className="flex gap-2">
                <input
                  id="gi-nice"
                  value={customNice}
                  onChange={(e) => setCustomNice(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      if (customNice.trim().length >= 3) {
                        toggleStringItem("customNiceToHaves", customNice);
                        setCustomNice("");
                      }
                    }
                  }}
                  placeholder="Add a Nice-to-Have bonus feature..."
                  className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (customNice.trim().length >= 3) {
                      toggleStringItem("customNiceToHaves", customNice);
                      setCustomNice("");
                    }
                  }}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/40"
                >
                  Add
                </button>
              </div>
              {answers.customNiceToHaves.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {answers.customNiceToHaves.map((item) => (
                    <span
                      key={item}
                      className="inline-flex items-center gap-1 rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-300"
                    >
                      {item}
                      <button
                        type="button"
                        aria-label={`Remove nice-to-have ${item}`}
                        onClick={() => toggleStringItem("customNiceToHaves", item)}
                        className="text-slate-500 hover:text-rose-300"
                      >
                        <X size={10} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1">
              <label htmlFor="gi-checks" className="block text-xs font-semibold text-slate-200">
                Optional developer acceptance check commands (one per line — no penalty if omitted)
              </label>
              <textarea
                id="gi-checks"
                rows={2}
                value={answers.acceptanceChecks}
                onChange={(e) => updateField("acceptanceChecks", e.target.value)}
                placeholder={"pnpm typecheck\npnpm test"}
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={stepIndex === 0}
            onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/40 disabled:opacity-40"
          >
            <ArrowLeft size={12} aria-hidden="true" />
            Back
          </button>
          {stepIndex < INTERVIEW_STEPS.length - 1 && (
            <button
              type="button"
              onClick={handleSkipStep}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0d111a] px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200"
            >
              <SkipForward size={12} aria-hidden="true" />
              Skip
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {stepIndex < INTERVIEW_STEPS.length - 1 ? (
            <button
              type="button"
              onClick={() => setStepIndex((i) => Math.min(INTERVIEW_STEPS.length - 1, i + 1))}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 hover:bg-sky-300"
            >
              Next Question
              <ArrowRight size={12} aria-hidden="true" />
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={onJumpToSolutionsCheck}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-1.5 text-xs font-bold text-slate-950"
              >
                Check Existing Solutions
                <ArrowRight size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={onSwitchToDirectEditor}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
              >
                Fine-Tune All Fields
              </button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}
