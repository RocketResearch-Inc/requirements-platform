"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface VoteButtonProps {
  slug: string;
  initialCount: number;
  initialVoted: boolean;
  isPublic: boolean;
  isAuthenticated: boolean;
  canVote: boolean;
  readOnly?: boolean;
  returnTo?: string;
  projectTitle: string;
}

export function VoteButton({
  slug,
  initialCount,
  initialVoted,
  isPublic,
  isAuthenticated,
  canVote,
  readOnly = false,
  returnTo,
  projectTitle,
}: VoteButtonProps) {
  const router = useRouter();
  const [voted, setVoted] = useState(initialVoted);
  const [count, setCount] = useState(initialCount);
  const [popped, setPopped] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleClick() {
    if (!isPublic || readOnly) return;

    if (!isAuthenticated) {
      const target = encodeURIComponent(returnTo ?? `/projects/${slug}`);
      router.push(`/signin?returnTo=${target}`);
      return;
    }

    if (!canVote || busy) return;

    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/vote`, {
        method: "POST",
      });
      const json = (await res.json()) as { voted?: boolean; voteCount?: number; error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not record vote.");
        return;
      }
      if (typeof json.voted === "boolean") {
        setVoted(json.voted);
        if (json.voted) {
          setPopped(true);
          window.setTimeout(() => setPopped(false), 320);
        }
      }
      if (typeof json.voteCount === "number") setCount(json.voteCount);
    } catch {
      setError("Network error while voting.");
    } finally {
      setBusy(false);
    }
  }

  if (!isPublic) {
    return (
      <div
        title="Private projects are excluded from public community voting"
        className="flex min-w-[60px] flex-col items-center justify-center rounded-xl border border-slate-800 bg-[#0d111a] px-2.5 py-2 font-mono text-xs text-slate-500"
      >
        <span>PRIV</span>
        <span className="text-[10px]">Invite</span>
      </div>
    );
  }

  return (
    <div className="project-vote flex flex-col items-center gap-1">
      <button
        type="button"
        onClick={handleClick}
        disabled={readOnly || busy || (isAuthenticated && !canVote)}
        aria-pressed={voted}
        aria-label={`${readOnly ? "Read-only" : !isAuthenticated ? "Sign in to upvote" : "Upvote"} ${projectTitle}, ${count} organic votes`}
        title={
          readOnly ? "Voting is disabled in this preview" : !isAuthenticated
            ? "Sign in with an account to upvote"
            : canVote
              ? voted
                ? "Remove upvote"
                : "Upvote to boost community visibility"
              : "Voting is unavailable for this project"
        }
        className={`flex min-w-[60px] flex-col items-center justify-center rounded-xl border px-2.5 py-2 font-mono transition ${
          popped ? "tactile-pop " : ""
        }${
          voted
            ? "border-emerald-400/50 bg-emerald-400/15 text-emerald-300"
            : "border-slate-700 bg-[#0d111a] text-slate-300 hover:border-emerald-400/50 hover:text-emerald-300"
        } disabled:cursor-not-allowed disabled:opacity-55`}
      >
        <span className="text-xs leading-none">▲</span>
        <span className="mt-1 text-sm font-bold">{count}</span>
      </button>
      {error && <span className="max-w-[140px] text-center text-[10px] text-rose-300">{error}</span>}
    </div>
  );
}
