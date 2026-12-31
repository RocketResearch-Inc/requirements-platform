"use client";

import { useEffect, useRef, useState } from "react";
import type { GroundedAnswer } from "@/lib/ai/discovery-providers";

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
      if (attr.name === "href" && (el.localName !== "a" ||
          !/^https:\/\/(?:[a-z0-9-]+\.)*google\.(?:com|cloud)\//i.test(attr.value))) return null;
      if (attr.name === "target" && !["_blank", "_self"].includes(attr.value)) return null;
    }
    const css = el.localName === "style" ? el.textContent : el.getAttribute("style");
    if (css && /@import|url\s*\(|image-set\s*\(|position\s*:\s*fixed|:host|\\/i.test(css)) return null;
  }
  return content;
}

export function GroundedSearchResult({ answer, dismiss }: { answer: GroundedAnswer; dismiss: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState<GroundedAnswer | null>(null);
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const root = container.shadowRoot ?? container.attachShadow({ mode: "open" });
    const fragment = suggestionsFragment(answer.suggestions);
    if (fragment) {
      root.replaceChildren(fragment);
      setReady(answer);
    }
    return () => root.replaceChildren();
  }, [answer]);
  return (
    <section className="space-y-3 break-words rounded-xl border border-sky-400/30 bg-slate-950 p-4 text-sm" aria-label="Google Search results">
      <div className="flex justify-between gap-2">
        <h3 className="font-semibold">Gemini with Google Search · visible only to you</h3>
        <button type="button" className="text-sky-300" onClick={dismiss}>Dismiss</button>
      </div>
      {ready === answer ? <>
        <p className="whitespace-pre-wrap">{answer.text}</p>
        <ol className="flex flex-wrap gap-3">
          {answer.sources.map(({ uri, title }, i) => (
            <li key={i}><a className="text-sky-300 underline" target="_blank" rel="noopener noreferrer" href={uri}>{title}</a></li>
          ))}
        </ol>
      </> : <p role="status">Waiting for Google Search suggestions. If unavailable, the answer stays hidden.</p>}
      <div ref={host} className="min-w-0" />
    </section>
  );
}
