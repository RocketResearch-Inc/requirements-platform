"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

interface StarButtonProps {
  slug: string;
  inviteToken?: string | null;
  initialStarred: boolean;
  initialCount: number;
  isAuthenticated: boolean;
  returnTo: string;
}

export function StarButton({
  slug,
  inviteToken,
  initialStarred,
  initialCount,
  isAuthenticated,
  returnTo,
}: StarButtonProps) {
  const router = useRouter();
  const [starred, setStarred] = useState(initialStarred);
  const [count, setCount] = useState(initialCount);
  const [popped, setPopped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleToggle() {
    if (!isAuthenticated) {
      router.push(`/signin?returnTo=${encodeURIComponent(returnTo)}`);
      return;
    }
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/star${qs}`, {
        method: "POST",
      });
      if (!res.ok) {
        setError(res.status === 401 ? "Sign in again to update your watchlist." : "Couldn’t update your watchlist.");
        return;
      }
      const json = (await res.json()) as { starred: boolean; starCount: number };
      setStarred(json.starred);
      if (json.starred) {
        setPopped(true);
        window.setTimeout(() => setPopped(false), 320);
      }
      setCount(json.starCount);
      router.refresh();
    } catch {
      setError("Couldn’t reach your watchlist. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={handleToggle}
        disabled={busy}
        aria-pressed={starred}
        aria-label={starred ? `Remove star (${count} saved)` : `Star and save this requirement (${count} saved)`}
        title="Personal bookmark saved to My Account — does not affect equal community vote ranking"
        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs font-semibold transition ${
          popped ? "tactile-pop " : ""
        }${
          starred
            ? "border-amber-400/50 bg-amber-400/15 text-amber-200"
            : "border-slate-700 bg-slate-900 text-slate-300 hover:border-amber-400/40 hover:text-amber-200"
        }`}
      >
        <span aria-hidden="true">{starred ? "★" : "☆"}</span>
        <span>{starred ? "Starred" : "Star"}</span>
        <span className="text-slate-400">({count})</span>
      </button>
      {error && <span role="alert" className="text-xs text-rose-300">{error}</span>}
    </>
  );
}
