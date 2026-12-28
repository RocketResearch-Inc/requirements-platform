"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { MessageSquare, Trash2 } from "lucide-react";
import { ReportButton } from "@/components/ReportButton";
import { RichText } from "@/components/RichText";
import { UserAvatar } from "@/components/UserAvatar";
import { formatRelativeTime } from "@/lib/time-format";

export interface ProjectDiscussionItem {
  id: string;
  authorId: string;
  authorLabel: string;
  authorUsername?: string | null;
  authorImage?: string | null;
  authorAccountTier?: "FREE" | "PRO" | "OFFICIAL";
  proBadge?: boolean;
  isRequester: boolean;
  body: string;
  createdAt: string;
}

interface ProjectDiscussionPanelProps {
  slug: string;
  inviteToken?: string | null;
  projectStatus: string;
  currentUserId: string | null;
  currentUserRole?: "USER" | "ADMIN" | null;
  isRequester: boolean;
  readOnly?: boolean;
  comments: ProjectDiscussionItem[];
}

export function ProjectDiscussionPanel({
  slug,
  inviteToken,
  projectStatus,
  currentUserId,
  currentUserRole = null,
  isRequester,
  readOnly = false,
  comments,
}: ProjectDiscussionPanelProps) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const canPostStatus = projectStatus === "OPEN" || projectStatus === "EVALUATING";
  const returnPath = inviteToken
    ? `/projects/${slug}?invite=${encodeURIComponent(inviteToken)}#spec-discussion`
    : `/projects/${slug}#spec-discussion`;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const trimmed = body.trim();
    if (trimmed.length < 2) {
      setError("Please enter at least 2 characters.");
      return;
    }

    setSubmitting(true);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/comments${qs}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ body: trimmed }),
      });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(json?.error ?? "Could not post your comment.");
        return;
      }
      setBody("");
      setNotice(isRequester ? "Clarification posted to the spec discussion." : "Question posted for the requester.");
      router.refresh();
    } catch {
      setError("Network error while posting comment.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDelete(commentId: string) {
    setRemovingId(commentId);
    setError(null);
    setNotice(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(
        `/api/projects/${encodeURIComponent(slug)}/comments/${encodeURIComponent(commentId)}${qs}`,
        { method: "DELETE" },
      );
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(json?.error ?? "Could not remove comment.");
        return;
      }
      setNotice("Comment removed.");
      router.refresh();
    } catch {
      setError("Network error while removing comment.");
    } finally {
      setRemovingId(null);
    }
  }

  return (
    <section
      id="spec-discussion"
      aria-label="Clarifying Questions & Spec Discussion"
      className="scroll-mt-24 space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            <MessageSquare size={13} aria-hidden="true" />
            <span>Clarifying Questions & Discussion ({comments.length})</span>
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Ask edge-case questions about scope, constraints, or deliverables before building a proposal.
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

      {comments.length === 0 ? (
        <p className="rounded-xl border border-dashed border-slate-800 bg-[#0d111a] px-4 py-4 text-xs text-slate-400">
          {canPostStatus
            ? "No clarifying questions yet. Ask the first question to sharpen the spec for builders."
            : "No discussion comments were posted on this spec."}
        </p>
      ) : (
        <ul className="space-y-3">
          {comments.map((c) => {
            const canRemove = Boolean(
              currentUserId &&
                (currentUserId === c.authorId || isRequester || currentUserRole === "ADMIN"),
            );
            return (
              <li
                key={c.id}
                id={`discussion-${c.id}`}
                tabIndex={-1}
                className={`scroll-mt-24 space-y-2 rounded-xl border p-4 target:ring-2 target:ring-sky-400 ${
                  c.isRequester
                    ? "border-sky-400/35 bg-sky-400/5"
                    : "border-slate-800 bg-[#0d111a]"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <UserAvatar image={c.authorImage} label={c.authorLabel} size="xs" />
                    {c.authorUsername ? (
                      <Link
                        href={`/u/${encodeURIComponent(c.authorUsername)}`}
                        className="text-xs font-bold text-slate-100 hover:text-sky-300 hover:underline"
                      >
                        @{c.authorUsername}
                      </Link>
                    ) : (
                      <span className="text-xs font-bold text-slate-100">@{c.authorLabel}</span>
                    )}
                    {c.isRequester && (
                      <span className="rounded-full border border-sky-400/40 bg-sky-400/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                        Requester
                      </span>
                    )}
                    {c.authorAccountTier === "OFFICIAL" && (
                      <span className="rounded-full border border-amber-400/35 bg-amber-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-300">
                        Official
                      </span>
                    )}
                    {c.proBadge && <span className="text-[11px] text-sky-300">Pro Supporter</span>}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-slate-500">
                      {formatRelativeTime(c.createdAt)}
                    </span>
                    {canRemove && (
                      <button
                        type="button"
                        disabled={removingId === c.id}
                        onClick={() => handleDelete(c.id)}
                        aria-label={`Remove comment by @${c.authorLabel}`}
                        className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20 disabled:opacity-60"
                      >
                        <Trash2 size={11} aria-hidden="true" />
                        <span>{removingId === c.id ? "Removing..." : "Remove"}</span>
                      </button>
                    )}
                  </div>
                </div>

                <RichText text={c.body} compact />

                {currentUserId && currentUserId !== c.authorId && (
                  <div>
                    <ReportButton targetType="COMMENT" targetId={c.id} inviteToken={inviteToken} />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {!readOnly && canPostStatus && (
        currentUserId ? (
          <form onSubmit={handleSubmit} className="space-y-2.5 border-t border-slate-800 pt-4">
            <label htmlFor={`spec-question-${slug}`} className="block text-xs font-semibold text-slate-300">
              {isRequester ? "Post a Clarification or Answer" : "Ask a Clarifying Question"}
            </label>
            <textarea
              id={`spec-question-${slug}`}
              rows={3}
              maxLength={2000}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={
                isRequester
                  ? "Answer builder questions or clarify scope edge cases (Markdown supported)..."
                  : "Ask about edge cases, constraints, target platforms, or acceptance criteria..."
              }
              className="w-full rounded-xl border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100 focus:border-sky-400 focus:outline-none"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] text-slate-500">
                Keep credentials and sensitive details out of discussion comments.
              </span>
              <button
                type="submit"
                disabled={submitting || body.trim().length < 2}
                className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-50"
              >
                {submitting ? "Posting..." : isRequester ? "Post Clarification" : "Post Question"}
              </button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-4 text-xs text-slate-400">
            <span>Sign in with a verified account to ask clarifying questions about this spec.</span>
            <Link
              href={`/signin?returnTo=${encodeURIComponent(returnPath)}`}
              className="rounded-lg border border-sky-400/40 bg-sky-400/10 px-3 py-1.5 font-semibold text-sky-300 hover:bg-sky-400/20"
            >
              Sign In to Ask a Question
            </Link>
          </div>
        )
      )}
    </section>
  );
}
