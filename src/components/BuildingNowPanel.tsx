"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Hammer } from "lucide-react";
import { UserAvatar } from "@/components/UserAvatar";
import { formatRelativeTime } from "@/lib/time-format";

export interface BuilderClaimItem {
  userId: string;
  authorLabel: string;
  authorUsername?: string | null;
  authorImage?: string | null;
  note: string | null;
  updatedAt: string;
}

interface BuildingNowPanelProps {
  slug: string;
  inviteToken?: string | null;
  projectStatus: string;
  currentUserId: string | null;
  isRequester: boolean;
  readOnly?: boolean;
  claims: BuilderClaimItem[];
}

export function BuildingNowPanel({
  slug,
  inviteToken,
  projectStatus,
  currentUserId,
  isRequester,
  readOnly = false,
  claims,
}: BuildingNowPanelProps) {
  const router = useRouter();
  const viewerClaim = currentUserId ? claims.find((c) => c.userId === currentUserId) ?? null : null;
  const [note, setNote] = useState(viewerClaim?.note ?? "");
  const [editingNote, setEditingNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOpenStatus = projectStatus === "OPEN" || projectStatus === "EVALUATING";
  const canClaim = !readOnly && isOpenStatus && Boolean(currentUserId) && !isRequester;

  if (!isOpenStatus && claims.length === 0) {
    return null;
  }

  async function handleSaveClaim(e?: React.FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/claims${qs}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ note: note.trim() || null }),
      });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(json?.error ?? "Could not update your building status.");
        return;
      }
      setEditingNote(false);
      router.refresh();
    } catch {
      setError("Network error while updating building status.");
    } finally {
      setBusy(false);
    }
  }

  async function handleClearClaim() {
    setBusy(true);
    setError(null);
    try {
      const qs = inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : "";
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/claims${qs}`, {
        method: "DELETE",
      });
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) {
        setError(json?.error ?? "Could not clear your building status.");
        return;
      }
      setNote("");
      setEditingNote(false);
      router.refresh();
    } catch {
      setError("Network error while clearing building status.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Active Builders"
      className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-slate-300">
            <Hammer size={13} className="text-amber-300" aria-hidden="true" />
            <span>Building Now ({claims.length})</span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Non-exclusive signal showing who is actively working on a solution. Competing proposals are always welcome.
          </p>
        </div>

        {canClaim && (
          <div className="flex flex-wrap items-center gap-2">
            {viewerClaim ? (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setEditingNote((v) => !v)}
                  className="rounded-lg border border-amber-400/40 bg-amber-400/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-400/25"
                >
                  {editingNote ? "Close Note" : "Update Build Note"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleClearClaim}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-rose-400/40 hover:text-rose-200"
                >
                  Stop Building
                </button>
              </>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => setEditingNote(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/45 bg-amber-400/15 px-3 py-1.5 text-xs font-bold text-amber-200 hover:bg-amber-400/25 disabled:opacity-50"
              >
                <Hammer size={13} aria-hidden="true" />
                <span>I&apos;m Building This</span>
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
          {error}
        </div>
      )}

      {canClaim && editingNote && (
        <form onSubmit={handleSaveClaim} className="flex flex-col gap-2 rounded-xl border border-amber-400/30 bg-[#0d111a] p-3 sm:flex-row">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={160}
            aria-label="Optional build status note"
            placeholder="Optional note (e.g., Building a Rust CLI with clap — targeting Sunday)..."
            className="flex-1 rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-amber-400 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-amber-400 px-3.5 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-50"
            >
              {busy ? "Saving..." : viewerClaim ? "Save Note" : "Mark Building Now"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setEditingNote(false)}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {claims.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {claims.map((c) => (
            <li
              key={c.userId}
              className="inline-flex max-w-full items-center gap-2 rounded-xl border border-slate-800 bg-[#0d111a] px-3 py-2 text-xs"
            >
              <UserAvatar image={c.authorImage} label={c.authorLabel} size="xs" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  {c.authorUsername ? (
                    <Link
                      href={`/u/${encodeURIComponent(c.authorUsername)}`}
                      className="font-semibold text-slate-100 hover:text-sky-300 hover:underline"
                    >
                      @{c.authorUsername}
                    </Link>
                  ) : (
                    <span className="font-semibold text-slate-100">@{c.authorLabel}</span>
                  )}
                  <span className="font-mono text-[10px] text-slate-500">
                    {formatRelativeTime(c.updatedAt)}
                  </span>
                </div>
                {c.note && <p className="truncate text-[11px] text-slate-400">{c.note}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
