"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { HelpCircle, X } from "lucide-react";

interface DismissibleFeedGuidanceProps {
  appName: string;
  initialDismissed: boolean;
  canPersist: boolean;
  renderPrimaryHeading?: boolean;
}

export function DismissibleFeedGuidance({
  appName,
  initialDismissed,
  canPersist,
  renderPrimaryHeading = false,
}: DismissibleFeedGuidanceProps) {
  const [dismissed, setDismissed] = useState(initialDismissed);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const showButtonRef = useRef<HTMLButtonElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);

  async function updateDismissed(nextDismissed: boolean) {
    setError(null);
    const previous = dismissed;
    setDismissed(nextDismissed);

    if (canPersist) {
      setSaving(true);
      try {
        const res = await fetch("/api/account/preferences", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ feedInstructionsDismissed: nextDismissed }),
        });
        if (!res.ok) {
          const json = (await res.json().catch(() => ({}))) as { error?: string };
          setDismissed(previous);
          setError(json.error ?? "Could not save feed instruction preference.");
          return;
        }
      } catch {
        setDismissed(previous);
        setError("Network error saving preference.");
        return;
      } finally {
        setSaving(false);
      }
    }

    setAnnouncement(
      nextDismissed ? `${appName} Feed instructions dismissed.` : `${appName} Feed instructions shown.`,
    );
    requestAnimationFrame(() => {
      if (nextDismissed) {
        showButtonRef.current?.focus();
      } else {
        headingRef.current?.focus();
      }
    });
  }

  return (
    <div className="space-y-2">
      <div className="sr-only" role="status" aria-live="polite">
        {announcement ?? ""}
      </div>

      {error && (
        <div role="alert" className="rounded-lg border border-rose-400/40 bg-rose-400/10 px-3 py-1.5 text-xs text-rose-200">
          {error}
        </div>
      )}

      {dismissed ? (
        <div className="flex items-center justify-between gap-2">
          {renderPrimaryHeading && <h1 className="sr-only">{appName} Feed</h1>}
          <span className="community-rail-kicker">{appName} Feed</span>
          <button
            ref={showButtonRef}
            type="button"
            disabled={saving}
            aria-expanded={false}
            onClick={() => updateDismissed(false)}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:border-sky-400/50 hover:text-sky-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-60"
          >
            <HelpCircle size={13} aria-hidden="true" />
            <span>Show feed guide</span>
          </button>
        </div>
      ) : (
        <section
          aria-label={`${appName} Feed instructions`}
          className="space-y-1.5"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="community-rail-kicker">{appName} · Requirements Index</div>
              {renderPrimaryHeading ? (
                <h1
                  ref={headingRef}
                  tabIndex={-1}
                  className="focus:outline-none"
                >
                  What do you wish existed?
                </h1>
              ) : (
                <h2
                  ref={headingRef}
                  tabIndex={-1}
                  className="focus:outline-none"
                >
                  What do you wish existed?
                </h2>
              )}
            </div>
            <button
              type="button"
              disabled={saving}
              aria-label={`Dismiss ${appName} Feed instructions`}
              onClick={() => updateDismissed(true)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-300 hover:border-sky-400/50 hover:text-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400 disabled:opacity-60"
            >
              <X size={13} aria-hidden="true" />
              <span>Dismiss</span>
            </button>
          </div>
          <p>
            Describe a software need as clear requirements, vote on what should be built, and compare working
            solutions—or discover something worth building.
          </p>
          <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1 text-[11px] font-medium text-sky-300">
            <Link href="/post-an-idea" className="hover:underline">
              Post an idea →
            </Link>
            <Link href="/ai-coding-specs" className="hover:underline">
              AI coding specs →
            </Link>
            <Link href="/spec-builder" className="hover:underline">
              Free spec builder →
            </Link>
          </div>
        </section>
      )}
    </div>
  );
}
