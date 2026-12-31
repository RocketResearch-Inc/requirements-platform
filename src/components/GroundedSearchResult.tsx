"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Copy, ExternalLink, FileText, X } from "lucide-react";
import type { GroundedAnswer } from "@/lib/ai/discovery-providers";
import {
  buildGroundedCitationLayout,
  formatGroundedAnswerForCopy,
  reviewGroundedDiscoveryAnswer,
  type GroundedReviewRequirementInput,
} from "@/lib/ai/grounded-citations";

// Only the Search entry point from provider metadata goes through this inert
// template. Never interpret model text as markup. Reject unexpected widgets
// in full and isolate Google's styles from the surrounding page.
function suggestionsFragment(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const content = template.content;
  if (!content.querySelector("a[href]")) return null;
  for (const el of content.querySelectorAll("*")) {
    if (!/^(style|div|span|a|svg|path|g|circle|rect|title|br|polygon|defs|clipPath)$/.test(el.localName)) return null;
    for (const attr of el.attributes) {
      if (/^(on|is$|ping$|download$|src|targetname|.*:href$)/i.test(attr.name)) return null;
      if (
        attr.name === "href" &&
        (el.localName !== "a" ||
          !/^https:\/\/(?:[a-z0-9-]+\.)*google\.(?:com|cloud)\//i.test(attr.value))
      ) {
        return null;
      }
      if (attr.name === "target" && !["_blank", "_self"].includes(attr.value)) return null;
    }
    const css = el.localName === "style" ? el.textContent : el.getAttribute("style");
    if (css && /@import|url\s*\(|image-set\s*\(|position\s*:\s*fixed|:host|\\/i.test(css)) return null;
  }
  return content;
}

export function GroundedSearchResult({
  answer,
  dismiss,
  requirements = [],
  specChangedSinceSearch = false,
}: {
  answer: GroundedAnswer;
  dismiss: () => void;
  requirements?: readonly GroundedReviewRequirementInput[];
  specChangedSinceSearch?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const plainTextRef = useRef<HTMLTextAreaElement>(null);
  const [ready, setReady] = useState<GroundedAnswer | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [showPlainText, setShowPlainText] = useState(false);

  const layout = useMemo(() => buildGroundedCitationLayout(answer), [answer]);
  const review = useMemo(
    () => reviewGroundedDiscoveryAnswer(answer, requirements),
    [answer, requirements],
  );
  const plainTextCopy = useMemo(() => formatGroundedAnswerForCopy(answer), [answer]);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const root = container.shadowRoot ?? container.attachShadow({ mode: "open" });
    const fragment = suggestionsFragment(answer.suggestions);
    if (fragment) {
      root.replaceChildren(fragment);
      setReady(answer);
    }
    setCopied(false);
    setCopyError(null);
    setShowPlainText(false);
    return () => root.replaceChildren();
  }, [answer]);

  async function handleCopyResult() {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(plainTextCopy);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setShowPlainText(true);
      setCopyError(
        "Clipboard access was blocked by your browser. Select and copy from the plain-text box below (which includes numbered sources), or export your own spec notes separately.",
      );
    }
  }

  const isReady = ready === answer;

  return (
    <section
      className="space-y-3 break-words rounded-xl border border-sky-400/35 bg-[#0d111a] p-4 text-sm text-slate-200"
      aria-label="Google Search results"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="space-y-0.5">
          <h3 className="text-sm font-semibold text-slate-100">
            Gemini with Google Search · visible only to you
          </h3>
          <p className="text-[11px] text-slate-400">
            Unverified search leads kept separate from your comparison matrix. Inline numbers link specific
            claims to their source; uncited text has no direct source link and needs hands-on checking.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isReady && (
            <>
              <button
                type="button"
                onClick={handleCopyResult}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
              >
                {copied ? (
                  <>
                    <Check size={12} className="text-emerald-400" aria-hidden="true" />
                    Copied with sources
                  </>
                ) : (
                  <>
                    <Copy size={12} aria-hidden="true" />
                    Copy result &amp; sources
                  </>
                )}
              </button>
              <button
                type="button"
                aria-expanded={showPlainText}
                onClick={() => setShowPlainText((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:border-sky-400/50 hover:text-slate-100"
              >
                <FileText size={12} aria-hidden="true" />
                {showPlainText ? "Hide plain-text view" : "Plain-text view"}
              </button>
            </>
          )}
          <button
            type="button"
            onClick={dismiss}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs font-semibold text-slate-300 hover:border-sky-400/50 hover:text-slate-100"
          >
            <X size={12} aria-hidden="true" />
            Dismiss
          </button>
        </div>
      </div>

      {specChangedSinceSearch && (
        <p
          role="status"
          className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-200"
        >
          Your requirements changed since this search ran — keeping your result visible and reviewing REQ numbers against the criteria submitted to Google Search.
        </p>
      )}

      {copyError && (
        <p role="status" className="rounded-lg border border-amber-400/35 bg-amber-400/10 px-3 py-1.5 text-xs text-amber-200">
          {copyError}
        </p>
      )}

      {isReady && showPlainText && (
        <div className="space-y-1.5 rounded-lg border border-slate-700 bg-[#07090e] p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>Plain-text result with inline citations and numbered source URLs</span>
            <button
              type="button"
              onClick={() => {
                plainTextRef.current?.focus();
                plainTextRef.current?.select();
              }}
              className="rounded border border-slate-700 bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-sky-300 hover:border-sky-400/50"
            >
              Select all
            </button>
          </div>
          <textarea
            ref={plainTextRef}
            readOnly
            aria-label="Plain-text discovery result with numbered sources"
            rows={10}
            value={plainTextCopy}
            className="w-full rounded-lg border border-slate-800 bg-[#0d111a] p-2.5 font-mono text-xs text-slate-200 focus:border-sky-400 focus:outline-none"
          />
        </div>
      )}

      {isReady ? (
        <>
          {review.products.length > 0 && (
            <div
              aria-label="Deterministic GetReqs claim review"
              className="space-y-2.5 rounded-lg border border-amber-400/30 bg-amber-400/5 p-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-amber-200">
                  GetReqs Structural Citation Check (verify hands-on before relying on prose leads)
                </span>
                <span className="font-mono text-[10px] text-amber-300/90">
                  {review.downgradedCount > 0
                    ? `${review.downgradedCount} uncited/incomplete claim${review.downgradedCount === 1 ? "" : "s"} downgraded to Unknown`
                    : "All Met/Unmet rows carry source links"}
                </span>
              </div>
              <div className="space-y-2">
                {review.products.map((prod) => (
                  <div
                    key={prod.rawHeading}
                    className="space-y-1.5 rounded-lg border border-slate-800 bg-[#07090e] p-2.5"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <strong className="text-slate-100">{prod.productName}</strong>
                      {prod.planAndPrice && (
                        <span className="text-[11px] text-slate-300">
                          Plan &amp; Price: {prod.planAndPrice}
                        </span>
                      )}
                    </div>
                    {prod.productWarnings.map((w, i) => (
                      <p key={i} className="text-[11px] text-amber-200">
                        Note: {w}
                      </p>
                    ))}
                    <ul className="space-y-1">
                      {prod.requirements.map((item) => (
                        <li key={item.requirementKey} className="space-y-0.5 text-[11px]">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[10px] text-slate-400">
                              {item.requirementKey}
                            </span>
                            {item.specPriority && (
                              <span
                                className={`rounded px-1 py-0.25 font-mono text-[9px] font-bold ${
                                  item.specPriority === "MUST"
                                    ? "bg-sky-400/15 text-sky-300"
                                    : "bg-slate-800 text-slate-400"
                                }`}
                              >
                                {item.specPriority}
                              </span>
                            )}
                            <span
                              className={`font-semibold ${
                                item.reviewedStatus === "Met"
                                  ? "text-emerald-300"
                                  : item.reviewedStatus === "Unmet"
                                    ? "text-rose-300"
                                    : item.reviewedStatus === "Partial"
                                      ? "text-amber-200"
                                      : "text-slate-300"
                              }`}
                            >
                              {item.reviewedStatus}
                            </span>
                            {item.downgraded && (
                              <span className="rounded bg-amber-400/15 px-1.5 py-0.25 text-[10px] text-amber-200">
                                Raw: {item.claimedStatus} → Verify hands-on
                              </span>
                            )}
                            {item.sourceIndices.length > 0 && (
                              <span className="font-mono text-[10px] text-sky-300">
                                {item.sourceIndices.map((idx) => `[${idx + 1}]`).join("")}
                              </span>
                            )}
                          </div>
                          {item.warnings.map((w, idx) => (
                            <p key={idx} className="pl-2 text-[10px] text-amber-200/90">
                              ↳ {w}
                            </p>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="whitespace-pre-wrap text-xs leading-relaxed text-slate-200">
            {layout.runs.map((run, idx) => (
              <span key={idx}>
                {run.text}
                {run.sourceIndices.length > 0 && (
                  <span className="ml-0.5 inline-flex flex-wrap items-baseline gap-0.5 align-baseline">
                    {run.sourceIndices.map((sourceIdx) => {
                      const src = answer.sources[sourceIdx];
                      if (!src) return null;
                      return (
                        <a
                          key={sourceIdx}
                          href={src.uri}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Source ${sourceIdx + 1}: ${src.title}`}
                          className="rounded bg-sky-400/15 px-1 py-0.25 text-[10px] font-semibold text-sky-300 hover:underline"
                        >
                          [{sourceIdx + 1}]
                        </a>
                      );
                    })}
                  </span>
                )}
              </span>
            ))}
          </div>

          {answer.sources.length > 0 && (
            <div className="space-y-1.5 border-t border-slate-800/80 pt-2.5">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Referenced Google Search Sources ({answer.sources.length})
              </div>
              <ol className="grid gap-1.5 text-xs sm:grid-cols-2">
                {answer.sources.map(({ uri, title }, i) => (
                  <li key={`${i}-${uri}`} className="flex items-start gap-1.5">
                    <span className="shrink-0 font-semibold text-slate-400">[{i + 1}]</span>
                    <a
                      className="inline-flex items-center gap-1 text-sky-300 hover:underline"
                      target="_blank"
                      rel="noopener noreferrer"
                      href={uri}
                    >
                      <span>{title}</span>
                      <ExternalLink size={10} className="shrink-0" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </>
      ) : (
        <p role="status" className="text-xs text-slate-400">
          Waiting for Google Search suggestions. If unavailable, the answer stays hidden.
        </p>
      )}
      <div ref={host} className="min-w-0" />
    </section>
  );
}
