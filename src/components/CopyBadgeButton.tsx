"use client";

import { useState } from "react";
import { Award, Check } from "lucide-react";

interface CopyBadgeButtonProps {
  markdown: string;
  label?: string;
}

export function CopyBadgeButton({
  markdown,
  label = "Copy README Badge",
}: CopyBadgeButtonProps) {
  const [copied, setCopied] = useState(false);

  async function handleCopy() {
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
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <button
      type="button"
      onClick={handleCopy}
      title="Copy Markdown badge for your GitHub README linking back to this verified GetReqs spec"
      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 font-mono text-xs font-semibold transition ${
        copied
          ? "border-emerald-400/60 bg-emerald-400/20 text-emerald-200"
          : "border-slate-700 bg-slate-900 text-slate-200 hover:border-emerald-400/50 hover:text-emerald-200"
      }`}
    >
      {copied ? <Check size={13} aria-hidden="true" /> : <Award size={13} aria-hidden="true" />}
      <span>{copied ? "README Badge Copied!" : label}</span>
    </button>
  );
}
