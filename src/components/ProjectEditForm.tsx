"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { ProjectVisibility } from "@/lib/entitlements";
import {
  buildProjectEditPayload,
  reorderRequirements,
  resolveRequirementFocusTarget,
  type RequirementFocusTarget,
} from "@/lib/draft-storage";
import { validateUpdateProjectInput, type RequirementDraftInput } from "@/lib/validation";

interface ProjectEditFormProps {
  slug: string;
  hasSubmittedSolutions?: boolean;
  hasFundedBounty?: boolean;
  initial: {
    title: string;
    description: string;
    deliverable: string;
    acceptanceChecks?: string;
    tags: string[];
    visibility: ProjectVisibility;
    requirements: RequirementDraftInput[];
  };
}

export function ProjectEditForm({
  slug,
  hasSubmittedSolutions = false,
  hasFundedBounty = false,
  initial,
}: ProjectEditFormProps) {
  const router = useRouter();
  const reqInputRef = useRef<HTMLInputElement | null>(null);
  const reqListRef = useRef<HTMLUListElement | null>(null);
  const pendingFocusRef = useRef<RequirementFocusTarget | null>(null);
  const [title, setTitle] = useState(initial.title);
  const [description, setDescription] = useState(initial.description);
  const [deliverable, setDeliverable] = useState(initial.deliverable);
  const [acceptanceChecks, setAcceptanceChecks] = useState(initial.acceptanceChecks ?? "");
  const [tagsText, setTagsText] = useState(initial.tags.join(", "));
  const [visibility, setVisibility] = useState<ProjectVisibility>(initial.visibility);
  const [requirements, setRequirements] = useState<RequirementDraftInput[]>(initial.requirements);
  const [newReqTitle, setNewReqTitle] = useState("");
  const [liveAnnouncement, setLiveAnnouncement] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const target = pendingFocusRef.current;
    if (!target) return;
    pendingFocusRef.current = null;
    if (target.kind === "input") {
      reqInputRef.current?.focus();
      return;
    }
    const selector = `[data-req-control="${target.control}-${target.index}"]`;
    const btn = reqListRef.current?.querySelector<HTMLButtonElement>(selector);
    if (btn && !btn.disabled) {
      btn.focus();
    } else {
      reqInputRef.current?.focus();
    }
  }, [requirements]);

  function addRequirement() {
    if (hasSubmittedSolutions) return;
    const trimmed = newReqTitle.trim();
    if (trimmed.length < 3) {
      setError("Each requirement item must be at least 3 characters.");
      reqInputRef.current?.focus();
      return;
    }
    setError(null);
    setRequirements((prev) => [...prev, { title: trimmed, priority: "MUST_HAVE" }]);
    setNewReqTitle("");
    setLiveAnnouncement(`Added must-have requirement: ${trimmed}`);
    reqInputRef.current?.focus();
  }

  function togglePriority(index: number) {
    if (hasSubmittedSolutions) return;
    pendingFocusRef.current = resolveRequirementFocusTarget("toggle", index, requirements.length);
    setRequirements((prev) =>
      prev.map((item, idx) => {
        if (idx !== index) return item;
        const nextPriority = item.priority === "MUST_HAVE" ? "NICE_TO_HAVE" : "MUST_HAVE";
        setLiveAnnouncement(
          `Changed "${item.title}" to ${nextPriority === "MUST_HAVE" ? "must-have" : "nice-to-have"}.`,
        );
        return { ...item, priority: nextPriority };
      }),
    );
  }

  function moveRequirement(index: number, direction: -1 | 1) {
    if (hasSubmittedSolutions) return;
    const target = index + direction;
    if (target < 0 || target >= requirements.length) return;
    pendingFocusRef.current = resolveRequirementFocusTarget(
      direction < 0 ? "move-up" : "move-down",
      target,
      requirements.length,
    );
    setRequirements((prev) => {
      if (prev[index]) {
        setLiveAnnouncement(`Moved "${prev[index].title}" ${direction < 0 ? "up" : "down"}.`);
      }
      return reorderRequirements(prev, index, direction);
    });
  }

  function removeRequirement(index: number) {
    if (hasSubmittedSolutions) return;
    const removed = requirements[index];
    pendingFocusRef.current = resolveRequirementFocusTarget("remove", index, requirements.length - 1);
    setRequirements((prev) => prev.filter((_, idx) => idx !== index));
    if (removed) {
      setLiveAnnouncement(`Removed requirement: ${removed.title}`);
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    const payload = {
      ...buildProjectEditPayload({
        title,
        description,
        deliverable,
        tagsText,
        visibility,
        requirements,
        newReqTitle,
        hasSubmittedSolutions,
      }),
      acceptanceChecks: acceptanceChecks.trim() || null,
    };

    const validation = validateUpdateProjectInput(payload);
    if (!validation.ok) {
      setError(validation.errors.join(" "));
      return;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(validation.data),
      });
      const json = (await res.json()) as { error?: string; errors?: string[] };
      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not save changes.");
        return;
      }
      router.push(`/projects/${encodeURIComponent(slug)}`);
      router.refresh();
    } catch {
      setError("Network error while saving project.");
    } finally {
      setSaving(false);
    }
  }

  async function handleCancelProject() {
    setError(null);
    setCancelling(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/cancel`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not cancel project.");
        return;
      }
      router.push("/account");
      router.refresh();
    } catch {
      setError("Network error while cancelling project.");
    } finally {
      setCancelling(false);
    }
  }

  return (
    <form
      onSubmit={handleSave}
      className="space-y-5 rounded-2xl border border-slate-800 bg-[#111725] p-6 shadow-2xl"
    >
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        {liveAnnouncement}
      </div>

      {error && (
        <div
          role="alert"
          className="rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-2 text-sm text-rose-200"
        >
          {error}
        </div>
      )}

      <div>
        <label htmlFor="edit-title" className="mb-1 block text-xs font-semibold text-slate-300">
          Project Title
        </label>
        <input
          id="edit-title"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          required
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
        />
      </div>

      <div>
        <label htmlFor="edit-desc" className="mb-1 block text-xs font-semibold text-slate-300">
          Problem Context &amp; Description
        </label>
        <textarea
          id="edit-desc"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          required
          rows={4}
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
        />
      </div>

      <div>
        <label htmlFor="edit-req-input" className="mb-1 block text-xs font-semibold text-slate-300">
          Structured Requirements ({requirements.length})
        </label>
        {hasSubmittedSolutions ? (
          <div
            role="status"
            className="mb-2 rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-2 text-xs text-amber-200"
          >
            Itemized requirements are locked while proposed solutions exist so existing requirement coverage mappings
            stay intact. You can still update the title, description, deliverable, tags, and Public/Private visibility.
          </div>
        ) : (
          <div className="flex gap-2">
            <input
              ref={reqInputRef}
              id="edit-req-input"
              value={newReqTitle}
              onChange={(e) => setNewReqTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  addRequirement();
                }
              }}
              placeholder="Add another requirement and press Enter..."
              className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
            <button
              type="button"
              onClick={addRequirement}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-100"
            >
              + Add
            </button>
          </div>
        )}

        <ul ref={reqListRef} className="mt-2 space-y-1.5" aria-label="Project requirements">
          {requirements.map((item, idx) => (
            <li
              key={`${item.title}-${idx}`}
              className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[#07090e] px-3 py-2 text-sm"
            >
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-req-control={`toggle-${idx}`}
                  disabled={hasSubmittedSolutions}
                  onClick={() => togglePriority(idx)}
                  aria-label={`Toggle priority for ${item.title}, currently ${
                    item.priority === "MUST_HAVE" ? "must have" : "nice to have"
                  }`}
                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-bold disabled:opacity-70 ${
                    item.priority === "MUST_HAVE"
                      ? "border border-sky-400/40 bg-sky-400/15 text-sky-300"
                      : "border border-slate-700 bg-slate-800 text-slate-400"
                  }`}
                >
                  {item.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                </button>
                <span className="text-slate-200">{item.title}</span>
              </div>
              {!hasSubmittedSolutions && (
                <div className="flex items-center gap-1.5 text-xs">
                  <button
                    type="button"
                    data-req-control={`move-up-${idx}`}
                    onClick={() => moveRequirement(idx, -1)}
                    disabled={idx === 0}
                    aria-label={`Move "${item.title}" up`}
                    className="px-1 text-slate-400 hover:text-slate-100 disabled:opacity-30"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    data-req-control={`move-down-${idx}`}
                    onClick={() => moveRequirement(idx, 1)}
                    disabled={idx === requirements.length - 1}
                    aria-label={`Move "${item.title}" down`}
                    className="px-1 text-slate-400 hover:text-slate-100 disabled:opacity-30"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    data-req-control={`remove-${idx}`}
                    onClick={() => removeRequirement(idx)}
                    aria-label={`Remove requirement: ${item.title}`}
                    className="px-1 text-slate-500 hover:text-rose-400"
                  >
                    ✕
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div>
        <label htmlFor="edit-deliverable" className="mb-1 block text-xs font-semibold text-slate-300">
          Desired Deliverable
        </label>
        <input
          id="edit-deliverable"
          value={deliverable}
          onChange={(e) => setDeliverable(e.target.value)}
          required
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
        />
      </div>

      <div>
        <label htmlFor="edit-acceptance-checks" className="mb-1 block text-xs font-semibold text-slate-300">
          Executable Acceptance Checks (Optional)
        </label>
        <textarea
          id="edit-acceptance-checks"
          rows={3}
          maxLength={4000}
          value={acceptanceChecks}
          onChange={(e) => setAcceptanceChecks(e.target.value)}
          placeholder={"REQ-1: npm test -- --grep offline\nREQ-2: node ./cli.js --help"}
          className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 font-mono text-xs text-slate-100"
        />
        <p className="mt-1 text-[11px] text-slate-500">
          One command per line (e.g. <code>REQ-1: command</code>). Exported into the downloadable local/CI runner for builders.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor="edit-tags" className="mb-1 block text-xs font-semibold text-slate-300">
            Tags (comma-separated)
          </label>
          <input
            id="edit-tags"
            value={tagsText}
            onChange={(e) => setTagsText(e.target.value)}
            placeholder="devtools, docker, ai"
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
          />
        </div>

        <div>
          <label htmlFor="edit-visibility" className="mb-1 block text-xs font-semibold text-slate-300">
            Visibility
          </label>
          <select
            id="edit-visibility"
            value={visibility}
            onChange={(e) => setVisibility(e.target.value as ProjectVisibility)}
            className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
          >
            <option value="PUBLIC">Public — Anyone can browse and vote</option>
            <option value="PRIVATE">Private — Only people you invite</option>
          </select>
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
        <div>
          {!hasFundedBounty && (
            confirmingCancel ? (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-rose-300">Cancel this project permanently?</span>
                <button
                  type="button"
                  disabled={cancelling || saving}
                  onClick={handleCancelProject}
                  className="rounded-lg border border-rose-400/50 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/25 disabled:opacity-60"
                >
                  {cancelling ? "Cancelling..." : "Yes, Cancel Project"}
                </button>
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => setConfirmingCancel(false)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300"
                >
                  Keep Open
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmingCancel(true)}
                className="rounded-lg border border-rose-400/35 bg-rose-500/10 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:border-rose-400/60"
              >
                Cancel Project
              </button>
            )
          )}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => router.push(`/projects/${encodeURIComponent(slug)}`)}
            className="rounded-lg border border-slate-700 bg-slate-900 px-4 py-2 text-sm font-semibold text-slate-200"
          >
            Back
          </button>
          <button
            type="submit"
            disabled={saving || cancelling}
            className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-5 py-2 text-sm font-bold text-slate-950 disabled:opacity-60"
          >
            {saving ? "Saving..." : "Save Changes"}
          </button>
        </div>
      </div>
    </form>
  );
}
