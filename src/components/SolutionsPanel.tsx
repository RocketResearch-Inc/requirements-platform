"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, ExternalLink, GitBranch } from "lucide-react";
import { CopyBadgeButton } from "@/components/CopyBadgeButton";
import { ReportButton } from "@/components/ReportButton";
import { RichText } from "@/components/RichText";
import { UserAvatar } from "@/components/UserAvatar";
import { formatRelativeTime } from "@/lib/time-format";
import {
  buildProposalAnchorId,
  resolveVisibleProposalHashTarget,
} from "@/lib/account-summary";
import { resolveEarnedCompletionBadge } from "@/lib/completion-badges";
import {
  SOLUTION_WITHDRAWN_EVENT,
  formatAcceptButtonLabel,
  formatAcceptNotice,
  type BountyProviderKind,
} from "@/lib/bounty-display";
import {
  canAuthorReviseSolution,
  type SolutionStatus,
} from "@/lib/solutions-service";
import type { RequirementCoverageStatus, SolutionEvaluationAction } from "@/lib/validation";

export interface SolutionPanelItem {
  id: string;
  authorId: string;
  authorLabel: string;
  authorImage?: string | null;
  proBadge?: boolean;
  pinnedWork?: { title: string; href: string } | null;
  authorAccountTier?: "FREE" | "PRO" | "OFFICIAL";
  authorPublicAcceptedCount?: number;
  summary: string;
  approach: string | null;
  deliverableUrl: string | null;
  repositoryUrl: string | null;
  deliverableNotes: string | null;
  status: SolutionStatus;
  createdAt: string;
  responses: Array<{
    requirementItemId: string;
    requirementTitle: string;
    status: RequirementCoverageStatus;
    notes: string | null;
  }>;
  comments: Array<{
    id: string;
    authorLabel: string;
    body: string;
    createdAt: string;
  }>;
}

interface SolutionsPanelRequirement {
  id: string;
  title: string;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
}

interface SolutionsPanelProps {
  slug: string;
  inviteToken?: string | null;
  projectStatus: string;
  hasFundedBounty: boolean;
  bountyProvider?: BountyProviderKind | null;
  currentUserId: string | null;
  isRequester: boolean;
  requirements?: SolutionsPanelRequirement[];
  acceptedReadmeBadgeMarkdown?: string | null;
  solutions: SolutionPanelItem[];
}

const STATUS_BADGE: Record<SolutionStatus, string> = {
  SUBMITTED: "border-slate-700 bg-slate-900 text-slate-300",
  SHORTLISTED: "border-sky-400/40 bg-sky-400/15 text-sky-300",
  CHANGES_REQUESTED: "border-amber-400/40 bg-amber-400/15 text-amber-300",
  ACCEPTED: "border-emerald-400/50 bg-emerald-400/15 text-emerald-300",
  REJECTED: "border-rose-400/35 bg-rose-400/10 text-rose-300",
  WITHDRAWN: "border-slate-800 bg-slate-900 text-slate-500",
};

export function SolutionsPanel({
  slug,
  inviteToken,
  projectStatus,
  hasFundedBounty,
  bountyProvider = null,
  currentUserId,
  isRequester,
  requirements = [],
  acceptedReadmeBadgeMarkdown = null,
  solutions,
}: SolutionsPanelProps) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [revisionDraft, setRevisionDraft] = useState<{
    summary: string;
    approach: string;
    repositoryUrl: string;
    deliverableUrl: string;
    deliverableNotes: string;
    coverage: Record<string, { status: RequirementCoverageStatus; notes: string }>;
  } | null>(null);
  const [feedbackById, setFeedbackById] = useState<Record<string, string>>({});
  const [commentById, setCommentById] = useState<Record<string, string>>({});
  const [highlightedAnchorId, setHighlightedAnchorId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canEvaluateProject = isRequester && (projectStatus === "OPEN" || projectStatus === "EVALUATING");

  useEffect(() => {
    const visibleIds = solutions.map((s) => s.id);
    function syncHashFocus() {
      const targetAnchor = resolveVisibleProposalHashTarget(window.location.hash, visibleIds);
      setHighlightedAnchorId(targetAnchor);
      if (!targetAnchor) return;
      const el = document.getElementById(targetAnchor);
      if (!el) return;
      el.scrollIntoView?.({ behavior: "smooth", block: "center" });
      el.focus?.({ preventScroll: true });
    }
    syncHashFocus();
    window.addEventListener("hashchange", syncHashFocus);
    return () => {
      window.removeEventListener("hashchange", syncHashFocus);
    };
  }, [solutions]);

  function beginRevision(sol: SolutionPanelItem) {
    setError(null);
    setNotice(null);
    setEditingId(sol.id);
    const existingByReq = new Map(sol.responses.map((r) => [r.requirementItemId, r]));
    const coverageEntries = requirements.map((req) => {
      const existing = existingByReq.get(req.id);
      return [
        req.id,
        {
          status: existing?.status ?? ("PROPOSED" as RequirementCoverageStatus),
          notes: existing?.notes ?? "",
        },
      ] as const;
    });
    setRevisionDraft({
      summary: sol.summary,
      approach: sol.approach ?? "",
      repositoryUrl: sol.repositoryUrl ?? "",
      deliverableUrl: sol.deliverableUrl ?? "",
      deliverableNotes: sol.deliverableNotes ?? "",
      coverage: Object.fromEntries(coverageEntries),
    });
  }

  async function handleSaveRevision(solutionId: string) {
    if (!revisionDraft) return;
    setBusyId(solutionId);
    setError(null);
    setNotice(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/solutions/${encodeURIComponent(solutionId)}${qs}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            summary: revisionDraft.summary,
            approach: revisionDraft.approach,
            repositoryUrl: revisionDraft.repositoryUrl,
            deliverableUrl: revisionDraft.deliverableUrl,
            deliverableNotes: revisionDraft.deliverableNotes,
            ...(requirements.length > 0
              ? {
                  responses: requirements.map((req) => ({
                    requirementItemId: req.id,
                    status: revisionDraft.coverage[req.id]?.status ?? "PROPOSED",
                    notes: revisionDraft.coverage[req.id]?.notes ?? "",
                  })),
                }
              : {}),
          }),
        },
      );
      const json = (await res.json()) as { error?: string; errors?: string[] };
      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not save proposal revision.");
        return;
      }
      setEditingId(null);
      setRevisionDraft(null);
      setNotice("Proposal revised and resubmitted for requester evaluation.");
      router.refresh();
    } catch {
      setError("Network error while saving proposal revision.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleEvaluate(solutionId: string, action: SolutionEvaluationAction) {
    setBusyId(solutionId);
    setError(null);
    setNotice(null);

    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/solutions/${encodeURIComponent(solutionId)}/evaluate`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action,
            comment: feedbackById[solutionId]?.trim() || undefined,
          }),
        },
      );
      const json = (await res.json()) as {
        projectAccepted?: boolean;
        bountyPayoutStatus?: string;
        error?: string;
        errors?: string[];
      };

      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not evaluate solution.");
        return;
      }

      if (json.projectAccepted) {
        setNotice(
          formatAcceptNotice({
            bountyPayoutStatus: json.bountyPayoutStatus,
            bountyProvider,
          }),
        );
      } else {
        setNotice(`Updated solution evaluation (${action.replace("_", " ")}).`);
      }

      setFeedbackById((prev) => ({ ...prev, [solutionId]: "" }));
      router.refresh();
    } catch {
      setError("Network error while evaluating solution.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleWithdraw(solutionId: string) {
    setBusyId(solutionId);
    setError(null);
    setNotice(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/solutions/${encodeURIComponent(solutionId)}${qs}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ withdraw: true }),
        },
      );
      const json = (await res.json()) as { error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not withdraw solution.");
        return;
      }
      setNotice("Solution withdrawn.");
      window.dispatchEvent(new CustomEvent(SOLUTION_WITHDRAWN_EVENT, { detail: { solutionId, slug } }));
      router.refresh();
    } catch {
      setError("Network error while withdrawing solution.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleComment(solutionId: string) {
    const body = commentById[solutionId]?.trim() ?? "";
    if (body.length < 2) return;

    setBusyId(solutionId);
    setError(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/solutions/${encodeURIComponent(solutionId)}/comments${qs}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        },
      );
      const json = (await res.json()) as { error?: string; errors?: string[] };
      if (!res.ok) {
        setError(json.error ?? json.errors?.join(" ") ?? "Could not post comment.");
        return;
      }
      setCommentById((prev) => ({ ...prev, [solutionId]: "" }));
      router.refresh();
    } catch {
      setError("Network error while posting comment.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section
      id="proposed-solutions"
      className="scroll-mt-24 space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            Proposed Solutions ({solutions.length})
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            {isRequester
              ? "Review submitted proposals, request changes, shortlist candidates, or accept the winning deliverable."
              : "You can view your own proposals and any accepted solution for this project."}
          </p>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className="rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200"
        >
          {notice}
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

      {solutions.length === 0 ? (
        <p className="text-sm text-slate-400">No proposed solutions visible yet.</p>
      ) : (
        <div className="space-y-4">
          {(() => {
            const comparableSolutions = solutions.filter((s) => s.status !== "WITHDRAWN");
            if (requirements.length === 0 || comparableSolutions.length === 0) return null;
            const mustIds = new Set(requirements.filter((r) => r.priority === "MUST_HAVE").map((r) => r.id));
            return (
              <div
                aria-label="Requirement coverage comparison matrix"
                className="overflow-hidden rounded-xl border border-slate-800 bg-[#0d111a]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-2.5">
                  <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                    Requirement Coverage Matrix
                  </div>
                  <span className="font-mono text-[11px] text-slate-500">
                    {comparableSolutions.length === 1
                      ? "Self-scored checklist across 1 proposal"
                      : `Side-by-side comparison across ${comparableSolutions.length} proposals`}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[460px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 bg-[#07090e]/70 text-slate-400">
                        <th scope="col" className="px-3.5 py-2.5 font-mono text-[11px] font-semibold uppercase tracking-wider">
                          Requirement
                        </th>
                        {comparableSolutions.map((sol) => {
                          const byReq = new Map(sol.responses.map((r) => [r.requirementItemId, r]));
                          const metMust = [...mustIds].filter((id) => byReq.get(id)?.status === "MET").length;
                          const metAll = requirements.filter((r) => byReq.get(r.id)?.status === "MET").length;
                          return (
                            <th key={sol.id} scope="col" className="min-w-[132px] px-3 py-2.5 align-top">
                              <a
                                href={`#${buildProposalAnchorId(sol.id)}`}
                                className="block font-semibold text-slate-100 hover:text-sky-300 hover:underline"
                              >
                                @{sol.authorLabel}
                              </a>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[10px]">
                                <span
                                  className={`rounded-full border px-1.5 py-0.5 font-semibold ${STATUS_BADGE[sol.status]}`}
                                >
                                  {sol.status}
                                </span>
                                <span className="text-emerald-300">
                                  {mustIds.size > 0
                                    ? `${metMust}/${mustIds.size} MUST`
                                    : `${metAll}/${requirements.length} MET`}
                                </span>
                              </div>
                            </th>
                          );
                        })}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/70">
                      {requirements.map((req) => (
                        <tr key={req.id} className="hover:bg-slate-900/35">
                          <th scope="row" className="px-3.5 py-2.5 font-normal text-slate-200">
                            <div className="flex items-start gap-2">
                              <span
                                className={`mt-0.5 shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                                  req.priority === "MUST_HAVE"
                                    ? "border border-sky-400/40 bg-sky-400/15 text-sky-300"
                                    : "border border-slate-700 bg-slate-800 text-slate-400"
                                }`}
                              >
                                {req.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                              </span>
                              <span className="leading-snug">{req.title}</span>
                            </div>
                          </th>
                          {comparableSolutions.map((sol) => {
                            const resp = sol.responses.find((r) => r.requirementItemId === req.id);
                            const badgeTone =
                              resp?.status === "MET"
                                ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-300"
                                : resp?.status === "PARTIAL"
                                  ? "border-amber-400/40 bg-amber-400/15 text-amber-300"
                                  : resp?.status === "PROPOSED"
                                    ? "border-sky-400/35 bg-sky-400/10 text-sky-300"
                                    : "border-slate-800 bg-slate-900 text-slate-500";
                            return (
                              <td key={sol.id} className="px-3 py-2.5 align-top">
                                <span
                                  title={resp?.notes ?? undefined}
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${badgeTone}`}
                                >
                                  {resp?.status === "MET" && <CheckCircle2 size={10} aria-hidden="true" />}
                                  <span>{resp ? resp.status : "—"}</span>
                                </span>
                                {resp?.notes && (
                                  <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-slate-400">
                                    {resp.notes}
                                  </p>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
          {solutions.map((sol) => {
            const isAuthor = Boolean(currentUserId && sol.authorId === currentUserId);
            const canRevise = canAuthorReviseSolution({
              isAuthor,
              projectStatus,
              solutionStatus: sol.status,
            });
            const isEditingThis = editingId === sol.id && revisionDraft !== null;
            const canComment = isRequester || isAuthor;
            const isBusy = busyId === sol.id;

            const anchorId = buildProposalAnchorId(sol.id);
            const isHighlighted = highlightedAnchorId === anchorId;

            return (
              <article
                key={sol.id}
                id={anchorId}
                tabIndex={-1}
                aria-label={`Proposal by @${sol.authorLabel}, status ${sol.status}`}
                className={`scroll-mt-24 space-y-3 rounded-xl border p-4 focus:outline-none focus:ring-2 focus:ring-sky-400/70 ${
                  isHighlighted
                    ? "border-sky-400/70 bg-sky-400/5 ring-2 ring-sky-400/50"
                    : sol.status === "ACCEPTED"
                      ? "border-emerald-400/50 bg-emerald-400/5"
                      : "border-slate-800 bg-[#0d111a]"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <UserAvatar image={sol.authorImage} label={sol.authorLabel} size="xs" />
                    <span className="text-sm font-bold text-slate-100">@{sol.authorLabel}</span>
                    {(() => {
                      const badge = resolveEarnedCompletionBadge(sol.authorPublicAcceptedCount ?? 0);
                      if (badge.level === "NONE") return null;
                      return (
                        <span
                          title={badge.description}
                          className="rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300"
                        >
                          {badge.label}
                        </span>
                      );
                    })()}
                    {sol.proBadge && <span className="text-xs text-sky-300">Pro Supporter</span>}
                    {sol.pinnedWork && (
                      <a href={sol.pinnedWork.href} className="text-xs underline">Pinned work · {sol.pinnedWork.title}</a>
                    )}
                    {sol.authorAccountTier === "OFFICIAL" && (
                      <span
                        title="Official account, separate from requester-accepted history"
                        className="rounded-full border border-amber-400/35 bg-amber-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300"
                      >
                        Official
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatRelativeTime(sol.createdAt)}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${STATUS_BADGE[sol.status]}`}
                    >
                      {sol.status === "ACCEPTED" && <CheckCircle2 size={12} aria-hidden="true" />}
                      <span>{sol.status}</span>
                    </span>
                  </div>
                </div>

                <RichText text={sol.summary} />
                {currentUserId && <ReportButton targetType="SOLUTION" targetId={sol.id} inviteToken={inviteToken} />}
                {sol.approach && (
                  <div className="rounded-lg border border-slate-800/80 bg-[#07090e]/60 p-3">
                    <div className="mb-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                      Implementation Approach
                    </div>
                    <RichText text={sol.approach} compact />
                  </div>
                )}
                {sol.deliverableNotes && <RichText text={sol.deliverableNotes} compact />}

                {(sol.repositoryUrl || sol.deliverableUrl || (sol.status === "ACCEPTED" && acceptedReadmeBadgeMarkdown)) && (
                  <div className="flex flex-wrap items-center gap-2 pt-0.5 font-mono text-xs">
                    {sol.deliverableUrl && (
                      <a
                        href={sol.deliverableUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/10 px-3 py-1.5 font-semibold text-emerald-300 transition hover:border-emerald-400/70"
                      >
                        <ExternalLink size={13} aria-hidden="true" />
                        <span>Live Deliverable</span>
                      </a>
                    )}
                    {sol.repositoryUrl && (
                      <a
                        href={sol.repositoryUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-sky-400/35 bg-sky-400/10 px-3 py-1.5 font-semibold text-sky-300 transition hover:border-sky-400/65"
                      >
                        <GitBranch size={13} aria-hidden="true" />
                        <span>Source Repository</span>
                      </a>
                    )}
                    {sol.status === "ACCEPTED" && acceptedReadmeBadgeMarkdown && (
                      <CopyBadgeButton markdown={acceptedReadmeBadgeMarkdown} />
                    )}
                  </div>
                )}

                {sol.responses.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-800 pt-3">
                    <div className="font-mono text-[11px] uppercase text-slate-500">Requirement Coverage</div>
                    {sol.responses.map((r) => (
                      <div key={r.requirementItemId} className="flex flex-wrap items-center gap-2 text-xs">
                        <span
                          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${
                            r.status === "MET"
                              ? "border-emerald-400/40 bg-emerald-400/15 text-emerald-300"
                              : r.status === "PARTIAL"
                                ? "border-amber-400/40 bg-amber-400/15 text-amber-300"
                                : "border-sky-400/35 bg-sky-400/10 text-sky-300"
                          }`}
                        >
                          {r.status}
                        </span>
                        <span className="font-medium text-slate-200">{r.requirementTitle}</span>
                        {r.notes && <span className="text-slate-400">— {r.notes}</span>}
                      </div>
                    ))}
                  </div>
                )}

                {canEvaluateProject && sol.status !== "WITHDRAWN" && (
                  <div className="space-y-2 border-t border-slate-800 pt-3">
                    <input
                      type="text"
                      value={feedbackById[sol.id] ?? ""}
                      onChange={(e) =>
                        setFeedbackById((prev) => ({ ...prev, [sol.id]: e.target.value }))
                      }
                      placeholder="Optional evaluation feedback (saved to discussion thread)..."
                      className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100"
                    />
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleEvaluate(sol.id, "SHORTLIST")}
                        className="rounded-md border border-sky-400/40 bg-sky-400/10 px-3 py-1.5 text-xs font-semibold text-sky-300"
                      >
                        Shortlist
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleEvaluate(sol.id, "REQUEST_CHANGES")}
                        className="rounded-md border border-amber-400/40 bg-amber-400/10 px-3 py-1.5 text-xs font-semibold text-amber-300"
                      >
                        Request Changes
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleEvaluate(sol.id, "REJECT")}
                        className="rounded-md border border-rose-400/40 bg-rose-400/10 px-3 py-1.5 text-xs font-semibold text-rose-300"
                      >
                        Reject
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleEvaluate(sol.id, "ACCEPT")}
                        className="ml-auto rounded-md bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-1.5 text-xs font-bold text-slate-950"
                      >
                        {formatAcceptButtonLabel({ hasFundedBounty, bountyProvider })}
                      </button>
                    </div>
                  </div>
                )}

                {isEditingThis && revisionDraft && (
                  <div className="space-y-3 rounded-xl border border-sky-400/35 bg-[#07090e] p-3.5">
                    <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-300">
                      Revise Your Proposal
                    </div>
                    <div>
                      <label htmlFor={`rev-summary-${sol.id}`} className="mb-1 block text-xs font-semibold text-slate-300">
                        Solution Summary
                      </label>
                      <textarea
                        id={`rev-summary-${sol.id}`}
                        rows={3}
                        value={revisionDraft.summary}
                        onChange={(e) =>
                          setRevisionDraft((prev) => (prev ? { ...prev, summary: e.target.value } : prev))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-xs text-slate-100"
                      />
                    </div>
                    <div>
                      <label htmlFor={`rev-approach-${sol.id}`} className="mb-1 block text-xs font-semibold text-slate-300">
                        Technical Approach (Optional)
                      </label>
                      <textarea
                        id={`rev-approach-${sol.id}`}
                        rows={2}
                        value={revisionDraft.approach}
                        onChange={(e) =>
                          setRevisionDraft((prev) => (prev ? { ...prev, approach: e.target.value } : prev))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-2 text-xs text-slate-100"
                      />
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <div>
                        <label htmlFor={`rev-repo-${sol.id}`} className="mb-1 block text-xs font-semibold text-slate-300">
                          Repository URL (Optional)
                        </label>
                        <input
                          id={`rev-repo-${sol.id}`}
                          type="url"
                          value={revisionDraft.repositoryUrl}
                          onChange={(e) =>
                            setRevisionDraft((prev) => (prev ? { ...prev, repositoryUrl: e.target.value } : prev))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-1.5 text-xs text-slate-100"
                        />
                      </div>
                      <div>
                        <label htmlFor={`rev-deliv-${sol.id}`} className="mb-1 block text-xs font-semibold text-slate-300">
                          Deliverable / Demo URL (Optional)
                        </label>
                        <input
                          id={`rev-deliv-${sol.id}`}
                          type="url"
                          value={revisionDraft.deliverableUrl}
                          onChange={(e) =>
                            setRevisionDraft((prev) => (prev ? { ...prev, deliverableUrl: e.target.value } : prev))
                          }
                          className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-1.5 text-xs text-slate-100"
                        />
                      </div>
                    </div>
                    <div>
                      <label htmlFor={`rev-notes-${sol.id}`} className="mb-1 block text-xs font-semibold text-slate-300">
                        Deliverable Notes (Optional)
                      </label>
                      <input
                        id={`rev-notes-${sol.id}`}
                        value={revisionDraft.deliverableNotes}
                        onChange={(e) =>
                          setRevisionDraft((prev) => (prev ? { ...prev, deliverableNotes: e.target.value } : prev))
                        }
                        className="w-full rounded-lg border border-slate-700 bg-[#0d111a] px-3 py-1.5 text-xs text-slate-100"
                      />
                    </div>
                    {requirements.length > 0 && (
                      <div className="space-y-2 border-t border-slate-800 pt-3">
                        <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                          Update Requirement Coverage
                        </div>
                        {requirements.map((req) => {
                          const item = revisionDraft.coverage[req.id] ?? {
                            status: "PROPOSED" as RequirementCoverageStatus,
                            notes: "",
                          };
                          return (
                            <div
                              key={req.id}
                              className="grid gap-2 rounded-lg border border-slate-800 bg-[#0d111a] p-2.5 sm:grid-cols-[1fr_120px]"
                            >
                              <div className="space-y-1">
                                <div className="flex items-center gap-1.5 text-xs text-slate-200">
                                  <span className="font-mono text-[10px] text-sky-300">
                                    {req.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                                  </span>
                                  <span>{req.title}</span>
                                </div>
                                <input
                                  type="text"
                                  value={item.notes}
                                  onChange={(e) =>
                                    setRevisionDraft((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            coverage: {
                                              ...prev.coverage,
                                              [req.id]: { ...item, notes: e.target.value },
                                            },
                                          }
                                        : prev,
                                    )
                                  }
                                  placeholder="Proof or coverage note..."
                                  className="w-full rounded border border-slate-800 bg-[#07090e] px-2 py-1 text-xs text-slate-200"
                                />
                              </div>
                              <select
                                value={item.status}
                                aria-label={`Revised coverage status for ${req.title}`}
                                onChange={(e) =>
                                  setRevisionDraft((prev) =>
                                    prev
                                      ? {
                                          ...prev,
                                          coverage: {
                                            ...prev.coverage,
                                            [req.id]: {
                                              ...item,
                                              status: e.target.value as RequirementCoverageStatus,
                                            },
                                          },
                                        }
                                      : prev,
                                  )
                                }
                                className="self-start rounded border border-slate-700 bg-[#07090e] px-2 py-1 font-mono text-xs text-slate-100"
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
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingId(null);
                          setRevisionDraft(null);
                        }}
                        className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleSaveRevision(sol.id)}
                        className="rounded-md bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-60"
                      >
                        {isBusy ? "Saving..." : "Save & Resubmit"}
                      </button>
                    </div>
                  </div>
                )}

                {isAuthor &&
                  (projectStatus === "OPEN" || projectStatus === "EVALUATING") &&
                  sol.status !== "ACCEPTED" &&
                  sol.status !== "WITHDRAWN" && (
                    <div className="flex flex-wrap items-center justify-end gap-3 border-t border-slate-800 pt-2">
                      {canRevise && !isEditingThis && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => beginRevision(sol)}
                          className={`rounded-md px-3 py-1 text-xs font-semibold ${
                            sol.status === "CHANGES_REQUESTED"
                              ? "border border-amber-400/50 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
                              : "border border-sky-400/40 bg-sky-400/10 text-sky-300 hover:bg-sky-400/20"
                          }`}
                        >
                          {sol.status === "CHANGES_REQUESTED" ? "Revise & Resubmit" : "Revise Proposal"}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleWithdraw(sol.id)}
                        className="text-xs font-semibold text-rose-300 hover:underline"
                      >
                        Withdraw Proposal
                      </button>
                    </div>
                  )}

                {(sol.comments.length > 0 || canComment) && (
                  <div className="space-y-2 border-t border-slate-800 pt-3">
                    {sol.comments.map((c) => (
                      <div key={c.id} id={`comment-${c.id}`} tabIndex={-1} className="scroll-mt-24 target:ring-2 target:ring-sky-400 rounded-lg bg-[#07090e] px-3 py-2 text-xs">
                        <span className="font-semibold text-slate-300">@{c.authorLabel}: </span>
                        <span className="whitespace-pre-wrap break-words text-slate-400">{c.body}</span>
                        {currentUserId && <ReportButton targetType="COMMENT" targetId={c.id} inviteToken={inviteToken} />}
                      </div>
                    ))}
                    {canComment && (
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={commentById[sol.id] ?? ""}
                          onChange={(e) =>
                            setCommentById((prev) => ({ ...prev, [sol.id]: e.target.value }))
                          }
                          placeholder="Add a review comment..."
                          className="flex-1 rounded-lg border border-slate-800 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100"
                        />
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleComment(sol.id)}
                          className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200"
                        >
                          Comment
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
