"use client";

import { useState } from "react";
import { Check, Copy, Download, ExternalLink, FileJson } from "lucide-react";

interface CopySpecButtonProps {
  markdown: string;
  specJson?: string;
  filenameSlug: string;
  isPublic?: boolean;
  alignmentTool?: { name: string; url: string } | null;
}

export function CopySpecButton({
  markdown,
  specJson,
  filenameSlug,
  isPublic = false,
  alignmentTool = null,
}: CopySpecButtonProps) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCopy() {
    setError(null);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(markdown);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = markdown;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        document.body.removeChild(textarea);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError("Could not copy automatically. Use the download button instead.");
    }
  }

  function downloadText(content: string, extension: string, mimeType: string) {
    setError(null);
    const safeName = filenameSlug.replace(/[^a-z0-9-]/gi, "-").replace(/-+/g, "-").slice(0, 80) || "spec";
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${safeName}${extension}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-1">
      <button
        type="button"
        onClick={handleCopy}
        title="Copy structured Markdown spec to paste into Claude Code, Codex, or another AI coding agent"
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-semibold transition ${
          copied
            ? "tactile-pop border-emerald-400/60 bg-emerald-400/15 text-emerald-300"
            : "border-sky-400/40 bg-sky-400/10 text-sky-200 hover:border-sky-300/70 hover:bg-sky-400/20"
        }`}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        <span>{copied ? "Copied for AI Agent!" : "Copy Spec for AI Agent"}</span>
      </button>
      <button
        type="button"
        onClick={() => downloadText(markdown, ".md", "text/markdown;charset=utf-8")}
        aria-label="Download spec as Markdown file"
        title="Download spec as .md"
        className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 transition hover:border-sky-400/50 hover:text-sky-200"
      >
        <Download size={14} aria-hidden="true" />
      </button>
      {specJson && (
        <button
          type="button"
          onClick={() => downloadText(specJson, ".spec.json", "application/json;charset=utf-8")}
          aria-label="Download portable spec JSON"
          title="Download portable spec JSON (REQ-1, REQ-2, ...)"
          className="inline-flex items-center justify-center rounded-lg border border-slate-700 bg-slate-900 p-2 text-slate-300 transition hover:border-sky-400/50 hover:text-sky-200"
        >
          <FileJson size={14} aria-hidden="true" />
        </button>
      )}
      {isPublic && alignmentTool && (
        <a
          href={alignmentTool.url}
          target="_blank"
          rel="noreferrer"
          title={`Optional: track implementation drift against this spec using ${alignmentTool.name}`}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-xs font-medium text-slate-300 transition hover:border-sky-400/50 hover:text-sky-200"
        >
          <span>{alignmentTool.name}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </a>
      )}
      <span className="sr-only" role="status" aria-live="polite">
        {copied ? "Copied project spec as Markdown for AI agent." : error ?? ""}
      </span>
    </div>
  );
}
