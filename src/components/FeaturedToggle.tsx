"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Sparkles } from "lucide-react";

interface FeaturedToggleProps {
  slug: string;
  initialFeaturedUntil: string | null;
}

export function FeaturedToggle({ slug, initialFeaturedUntil }: FeaturedToggleProps) {
  const router = useRouter();
  const [featuredUntil, setFeaturedUntil] = useState<string | null>(initialFeaturedUntil);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isFeatured = Boolean(featuredUntil && new Date(featuredUntil).getTime() > Date.now());

  async function toggle(nextFeatured: boolean) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(slug)}/featured`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ featured: nextFeatured }),
      });
      const json = (await res.json().catch(() => ({}))) as { featuredUntil?: string | null; error?: string };
      if (!res.ok) {
        setError(json.error ?? "Could not update sponsored placement.");
        return;
      }
      setFeaturedUntil(json.featuredUntil ?? null);
      router.refresh();
    } catch {
      setError("Network error updating sponsored placement.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Pro Sponsored Placement"
      className="space-y-2.5 rounded-2xl border border-slate-800 bg-[#111725] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-amber-200">
            <Sparkles size={13} aria-hidden="true" />
            Pro Sponsored Placement (Labeled Slot)
          </div>
          <p className="text-xs text-slate-400">
            Makes this project eligible for the sponsored feed slot for up to 7 days. The most recently featured
            eligible project appears. Each member can feature one project at a time. Organic votes stay equal.
          </p>
        </div>

        <button
          type="button"
          disabled={busy}
          onClick={() => toggle(!isFeatured)}
          className={`rounded-lg px-3.5 py-2 text-xs font-semibold disabled:opacity-50 ${
            isFeatured
              ? "border border-amber-400/50 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25"
              : "border border-slate-700 bg-slate-900 text-slate-100 hover:border-sky-400/50"
          }`}
        >
          {busy ? "Saving..." : isFeatured ? "Remove Featured Placement" : "Feature in Sponsored Slot (7d)"}
        </button>
      </div>

      {isFeatured && featuredUntil && (
        <div role="status" className="font-mono text-[11px] text-amber-200">
          Active until {new Date(featuredUntil).toUTCString()}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-1.5 text-xs text-rose-200">
          {error}
        </div>
      )}
    </section>
  );
}
