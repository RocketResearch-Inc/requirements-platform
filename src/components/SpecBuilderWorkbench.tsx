"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Circle,
  Copy,
  Download,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { saveRequirementDraft } from "@/lib/draft-storage";
import {
  SPEC_BUILDER_PRESETS,
  buildClientSpecExports,
  evaluateSpecCompleteness,
  type SpecBuilderDraft,
} from "@/lib/spec-builder";
import type { RequirementDraftInput } from "@/lib/validation";

interface SpecBuilderWorkbenchProps {
  appName: string;
  draftStorageEnabled: boolean;
}

const EMPTY_DRAFT: SpecBuilderDraft = {
  title: "",
  description: "",
  deliverable: "",
  acceptanceChecks: "",
  tagsText: "",
  requirements: [],
};

export function SpecBuilderWorkbench({
  appName,
  draftStorageEnabled,
}: SpecBuilderWorkbenchProps) {
  const router = useRouter();
  const [draft, setDraft] = useState<SpecBuilderDraft>(SPEC_BUILDER_PRESETS[0].draft);
  const [newReqTitle, setNewReqTitle] = useState("");
  const [newReqPriority, setNewReqPriority] = useState<"MUST_HAVE" | "NICE_TO_HAVE">("MUST_HAVE");
  const [previewTab, setPreviewTab] = useState<"markdown" | "json">("markdown");
  const [copiedMode, setCopiedMode] = useState<"markdown" | "json" | null>(null);
  const [handoffNotice, setHandoffNotice] = useState<string | null>(null);

  const completeness = useMemo(() => evaluateSpecCompleteness(draft), [draft]);
  const exports = useMemo(() => buildClientSpecExports(draft, appName), [draft, appName]);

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
    setDraft((prev) => ({
      ...prev,
      requirements: prev.requirements.filter((_, i) => i !== index),
    }));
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

  async function copyExport(mode: "markdown" | "json") {
    const text = mode === "markdown" ? exports.markdown : exports.specJson;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      window.setTimeout(() => setCopiedMode(null), 2000);
    } catch {
      setHandoffNotice("Clipboard access was blocked by the browser. Use Download instead.");
    }
  }

  function downloadExport(mode: "markdown" | "json") {
    const text = mode === "markdown" ? exports.markdown : exports.specJson;
    const ext = mode === "markdown" ? ".spec.md" : ".spec.json";
    const mime = mode === "markdown" ? "text/markdown;charset=utf-8" : "application/json;charset=utf-8";
    const blob = new Blob([text], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${exports.filenameBase}${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handlePublishHandoff() {
    const validReqs: RequirementDraftInput[] = draft.requirements
      .filter((r) => r.title.trim().length >= 3)
      .map((r) => ({ title: r.title.trim(), priority: r.priority }));

    if (draftStorageEnabled) {
      try {
        saveRequirementDraft({
          title: draft.title.trim(),
          description: draft.description.trim(),
          deliverable: draft.deliverable.trim(),
          tags: exports.tags,
          visibility: "PUBLIC",
          bountyAmountCents: 0,
          requirements: validReqs,
        });
        router.push("/projects/new");
        return;
      } catch {
        // Fall through to copy + navigate guidance.
      }
    }

    try {
      await navigator.clipboard.writeText(exports.markdown);
      setHandoffNotice(
        `Copied your Markdown spec to the clipboard. Paste it into Post Requirements on ${appName} to publish.`,
      );
    } catch {
      setHandoffNotice(
        `Download your .spec.md file first, then open Post Requirements on ${appName} to publish.`,
      );
    }
    router.push("/projects/new");
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-4">
        <div className="space-y-1">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-300">
            Quick Start Examples
          </div>
          <p className="text-xs text-slate-400">
            Load a sample specification to see how structured requirements export cleanly for builders and AI coding agents, or start blank.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {SPEC_BUILDER_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setDraft(preset.draft);
                setHandoffNotice(null);
              }}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
            >
              {preset.label}
            </button>
          ))}
          <button
            type="button"
            onClick={() => {
              setDraft(EMPTY_DRAFT);
              setHandoffNotice(null);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-800 bg-[#0d111a] px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200"
          >
            <RotateCcw size={12} aria-hidden="true" />
            Blank
          </button>
        </div>
      </div>

      {handoffNotice && (
        <div
          role="status"
          className="rounded-xl border border-sky-400/35 bg-sky-400/10 px-4 py-3 text-xs text-sky-200"
        >
          {handoffNotice}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-12">
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-5 lg:col-span-7">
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
                Itemized Requirements ({draft.requirements.length})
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
                  setNewReqPriority(e.target.value === "NICE_TO_HAVE" ? "NICE_TO_HAVE" : "MUST_HAVE")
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
                Add at least 3 Must-Have requirements so builders and coding agents know exactly what counts as done.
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
                    <button
                      type="button"
                      aria-label={`Remove requirement ${idx + 1}`}
                      onClick={() => removeRequirement(idx)}
                      className="shrink-0 text-slate-500 hover:text-rose-300"
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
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
                onChange={(e) => setDraft((prev) => ({ ...prev, acceptanceChecks: e.target.value }))}
                placeholder={"pnpm typecheck\npnpm test"}
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 font-mono text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="space-y-4 lg:col-span-5">
          <section
            aria-label="Spec completeness check"
            className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
                Completeness Check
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
            <ul className="space-y-2 text-xs">
              {completeness.checks.map((check) => (
                <li key={check.id} className="flex items-start gap-2">
                  {check.passed ? (
                    <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Circle size={14} className="mt-0.5 shrink-0 text-slate-600" aria-hidden="true" />
                  )}
                  <div>
                    <div className={check.passed ? "font-medium text-slate-200" : "font-medium text-slate-400"}>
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
                    previewTab === "markdown" ? "bg-slate-800 text-sky-300" : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  AI Markdown (.md)
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewTab("json")}
                  className={`rounded-md px-2.5 py-1 font-semibold ${
                    previewTab === "json" ? "bg-slate-800 text-sky-300" : "text-slate-400 hover:text-slate-200"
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
                Want community votes, clarifying Q&amp;A, or working solutions?
              </p>
              <p className="text-[11px] leading-relaxed text-slate-400">
                Publish this specification on {appName} for free—public for community voting, or private with
                direct builder invites.
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handlePublishHandoff}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-2 text-xs font-bold text-slate-950"
                >
                  Publish on {appName}
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
                <Link
                  href="/explore"
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 hover:border-sky-400/40"
                >
                  Browse live specs
                </Link>
              </div>
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
