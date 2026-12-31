"use client";

import { useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Plus,
  SkipForward,
  Sparkles,
  X,
} from "lucide-react";
import {
  IDEA_CATEGORY_PROFILES,
  INTERVIEW_STEPS,
  resolveInterviewProfile,
  type GuidedInterviewAnswers,
  type IdeaCategoryId,
  type InterviewStepId,
} from "@/lib/guided-interview";

interface GuidedInterviewPanelProps {
  answers: GuidedInterviewAnswers;
  onChange: (next: GuidedInterviewAnswers) => void;
  onSwitchToDirectEditor: () => void;
  onJumpToSolutionsCheck: () => void;
  aiInterviewEnabled?: boolean;
  aiSpecProcessor?: string;
  isProActive?: boolean;
}

interface AiFollowUpQuestion {
  id: string;
  question: string;
  rationale: string;
  targetField: "users" | "existing" | "capabilities" | "constraints" | "deliverable";
  suggestedChips: string[];
}

const PRICING_CHIPS = [
  "Free / open-source",
  "One-time purchase (no subscription)",
  "Under $10/month",
  "Self-hostable",
];

export function GuidedInterviewPanel({
  answers,
  onChange,
  onSwitchToDirectEditor,
  onJumpToSolutionsCheck,
  aiInterviewEnabled = false,
  aiSpecProcessor,
  isProActive = false,
}: GuidedInterviewPanelProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [customCap, setCustomCap] = useState("");
  const [customConstraint, setCustomConstraint] = useState("");
  const [customNice, setCustomNice] = useState("");
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [aiQuestions, setAiQuestions] = useState<AiFollowUpQuestion[]>([]);

  const currentStep = INTERVIEW_STEPS[stepIndex] ?? INTERVIEW_STEPS[0];
  const profile = resolveInterviewProfile(answers);

  async function handleRequestAiQuestions() {
    setAiLoading(true);
    setAiError(null);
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
        questions?: AiFollowUpQuestion[];
        error?: string;
      };
      if (!res.ok || !json.questions) {
        setAiError(json.error ?? "Could not generate adaptive follow-up questions.");
        return;
      }
      setAiQuestions(json.questions);
    } catch {
      setAiError("Network error while requesting adaptive AI follow-up questions.");
    } finally {
      setAiLoading(false);
    }
  }

  function applyAiChip(q: AiFollowUpQuestion, chip: string) {
    if (q.targetField === "constraints") {
      toggleStringItem("confirmedConstraints", chip);
    } else if (q.targetField === "deliverable") {
      updateField("deliverableFormat", chip);
    } else if (q.targetField === "users") {
      updateField("targetUsers", chip);
    } else if (q.targetField === "existing") {
      updateField(
        "existingShortcomings",
        answers.existingShortcomings ? `${answers.existingShortcomings}\n${chip}` : chip,
      );
    } else {
      toggleStringItem("confirmedCapabilities", chip);
    }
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
    key: "confirmedCapabilities" | "confirmedConstraints" | "customNiceToHaves",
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
        return answers.targetUsers.trim().length > 0 || answers.problemContext.trim().length > 0;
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
          answers.customNiceToHaves.length > 0
        );
    }
  }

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
          <div className="space-y-2">
            <label htmlFor="gi-idea" className="sr-only">
              Plain-language idea description
            </label>
            <textarea
              id="gi-idea"
              rows={4}
              value={answers.idea}
              onChange={(e) => updateField("idea", e.target.value)}
              placeholder="e.g., An iPad vector illustration app with smooth Apple Pencil support, Affinity file import, and no AI or subscription..."
              className="w-full rounded-xl border border-slate-700 bg-[#07090e] px-3.5 py-2.5 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <p className="text-[11px] text-slate-500">
              Detected context: <span className="font-semibold text-slate-300">{profile.label}</span> (you can
              change this above at any time).
            </p>
            {aiInterviewEnabled && (
              <div className="space-y-2 rounded-xl border border-sky-400/25 bg-sky-400/5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-300">
                    Optional: ask{" "}
                    <strong>{aiSpecProcessor ?? "AI"}</strong> for 3–4 idea-specific follow-up questions (1
                    batched call, uses Pro spec allowance). This shares your idea, category, tools and confirmed criteria. Keep sensitive details out.
                  </span>
                  <button
                    type="button"
                    disabled={aiLoading || answers.idea.trim().length < 10}
                    onClick={handleRequestAiQuestions}
                    className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-400/15 px-2.5 py-1 text-[11px] font-semibold text-sky-200 hover:bg-sky-400/25 disabled:opacity-50"
                  >
                    <Sparkles size={11} aria-hidden="true" />
                    {aiLoading
                      ? "Generating..."
                      : isProActive
                        ? "Tailored AI Follow-Ups"
                        : "Tailored AI Follow-Ups (Pro)"}
                  </button>
                </div>
                {aiError && <p className="text-[11px] text-rose-300">{aiError}</p>}
                {aiQuestions.length > 0 && (
                  <div className="space-y-2 pt-1">
                    {aiQuestions.map((q) => (
                      <div key={q.id} className="space-y-1.5 rounded-lg border border-slate-800 bg-[#0d111a] p-2.5 text-xs">
                        <div className="font-semibold text-slate-100">{q.question}</div>
                        <p className="text-[11px] text-slate-400">{q.rationale}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {q.suggestedChips.map((chip) => (
                            <button
                              key={chip}
                              type="button"
                              onClick={() => applyAiChip(q, chip)}
                              className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-sky-200 hover:border-sky-400/50"
                            >
                              + {chip}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {currentStep.id === "users" && (
          <div className="space-y-3">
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
                {profile.suggestedUsers.map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => updateField("targetUsers", suggestion)}
                    className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                  >
                    + {suggestion}
                  </button>
                ))}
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
                placeholder="e.g., Graphic, Amadine, Affinity Designer V2"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <p className="text-[11px] text-slate-500">
                Any tools listed here are automatically available to compare in the Existing Solutions Matrix below.
              </p>
            </div>

            <div className="space-y-1">
              <label htmlFor="gi-shortcomings" className="block text-xs font-semibold text-slate-200">
                Why didn&apos;t they solve the problem?
              </label>
              <textarea
                id="gi-shortcomings"
                rows={3}
                value={answers.existingShortcomings}
                onChange={(e) => updateField("existingShortcomings", e.target.value)}
                placeholder="e.g., Missing native file import, bloated UX, forced subscription, or requires cloud login..."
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
                placeholder="Add a custom dealbreaker (e.g., Native Affinity file import)..."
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
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label htmlFor="gi-deliverable" className="block text-xs font-semibold text-slate-200">
                Expected deliverable
              </label>
              <input
                id="gi-deliverable"
                value={answers.deliverableFormat}
                onChange={(e) => updateField("deliverableFormat", e.target.value)}
                placeholder="e.g., Working web app with live demo link, or open-source CLI with tests"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {profile.suggestedDeliverables.map((deliv) => (
                  <button
                    key={deliv}
                    type="button"
                    onClick={() => updateField("deliverableFormat", deliv)}
                    className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
                  >
                    + {deliv}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="gi-pricing" className="block text-xs font-semibold text-slate-200">
                Budget / pricing preference (optional)
              </label>
              <input
                id="gi-pricing"
                value={answers.pricingPreference}
                onChange={(e) => updateField("pricingPreference", e.target.value)}
                placeholder="e.g., One-time purchase under $30 or free open-source"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
              <div className="flex flex-wrap gap-1.5">
                {PRICING_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    onClick={() => updateField("pricingPreference", chip)}
                    className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 text-[11px] text-slate-300 hover:border-sky-400/50"
                  >
                    {chip}
                  </button>
                ))}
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
                Optional acceptance check commands (one per line)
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
