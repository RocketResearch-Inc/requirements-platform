"use client";

import { useState } from "react";
import { Check, Copy, Download, Terminal } from "lucide-react";
import type { ParsedAcceptanceCheck } from "@/lib/acceptance-harness";

interface AcceptanceHarnessPanelProps {
  slug: string;
  inviteToken?: string | null;
  checks: ParsedAcceptanceCheck[];
}

export function AcceptanceHarnessPanel({
  slug,
  inviteToken,
  checks,
}: AcceptanceHarnessPanelProps) {
  const [copiedCmd, setCopiedCmd] = useState(false);

  const safeSlug = slug.replace(/[^a-z0-9-]/gi, "-").slice(0, 72) || "spec";
  const filename = `verify-${safeSlug}.mjs`;
  const harnessHref = `/api/projects/${encodeURIComponent(slug)}/harness${
    inviteToken ? `?invite=${encodeURIComponent(inviteToken)}` : ""
  }`;
  const dryRunCmd = `node ${filename}`;

  async function handleCopyCommand() {
    try {
      await navigator.clipboard?.writeText(dryRunCmd);
      setCopiedCmd(true);
      window.setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      // Ignore clipboard failure in restricted contexts.
    }
  }

  return (
    <section
      aria-label="Acceptance Verification & CI Harness"
      className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-emerald-300">
            <Terminal size={13} aria-hidden="true" />
            <span>Executable Acceptance Checks & Local/CI Harness</span>
          </h2>
          <p className="mt-1 text-xs text-slate-400">
            Requester commands can read files and credentials. Review them first and run only in a disposable environment without secrets. Defaults to{" "}
            <code className="text-slate-200">--dry-run</code> so you can review every command before passing{" "}
            <code className="text-slate-200">--run</code> to emit{" "}
            <code className="text-sky-300">getreqs-coverage.json</code> for 1-click import below.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href={harnessHref}
            download={filename}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-400/40 bg-emerald-400/15 px-3 py-1.5 font-mono text-xs font-semibold text-emerald-200 hover:bg-emerald-400/25"
          >
            <Download size={13} aria-hidden="true" />
            <span>Download {filename}</span>
          </a>
          <button
            type="button"
            onClick={handleCopyCommand}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-xs font-semibold text-slate-300 hover:border-sky-400/50"
          >
            {copiedCmd ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
            <span>{copiedCmd ? "Copied!" : dryRunCmd}</span>
          </button>
        </div>
      </div>

      {checks.length > 0 && (
        <ul className="space-y-1.5 rounded-xl border border-slate-800 bg-[#07090e] p-3 font-mono text-xs">
          {checks.map((chk, idx) => (
            <li key={`${chk.requirementKey ?? "global"}-${idx}`} className="flex flex-wrap items-baseline gap-2">
              <span className="shrink-0 rounded border border-sky-400/35 bg-sky-400/10 px-1.5 py-0.5 text-[10px] font-bold text-sky-300">
                {chk.requirementKey ?? "CHECK"}
              </span>
              <code className="break-all text-slate-200">{chk.command}</code>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
