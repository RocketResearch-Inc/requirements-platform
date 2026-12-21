"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Flag } from "lucide-react";

const REASON_OPTIONS = [
  { value: "SPAM", label: "Spam or promotional abuse" },
  { value: "MALICIOUS_LINK", label: "Malicious or deceptive link" },
  { value: "CREDENTIALS_OR_PII_EXPOSURE", label: "Exposed credentials or private information" },
  { value: "HARASSMENT", label: "Harassment or abusive content" },
  { value: "ILLEGAL_OR_HARMFUL", label: "Illegal or harmful request" },
  { value: "COPYRIGHT_OR_IMPERSONATION", label: "Copyright or impersonation" },
] as const;

const TARGET_LABELS = {
  PROJECT: "project",
  SOLUTION: "proposal",
  COMMENT: "comment",
  IMAGE: "image",
  PLEDGE: "pledge",
};

interface ReportButtonProps {
  targetType: keyof typeof TARGET_LABELS;
  targetId: string;
  inviteToken?: string | null;
}

export function ReportButton({ targetType, targetId, inviteToken }: ReportButtonProps) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const reasonField = useRef<HTMLSelectElement>(null);
  const receipt = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [details, setDetails] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<{ duplicate: boolean; id?: string } | null>(null);
  const label = `Report ${TARGET_LABELS[targetType]}`;

  useEffect(() => {
    if (confirmation) receipt.current?.focus();
    else if (open) reasonField.current?.focus();
  }, [confirmation, open]);

  function close() {
    setOpen(false);
    setError(null);
    trigger.current?.focus();
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    if (details.trim().length < 10) {
      setError("Describe the issue in at least 10 characters.");
      return;
    }
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/reports", {
        method: "POST",
        referrerPolicy: "no-referrer",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targetType,
          targetId,
          reason,
          details: details.trim(),
          inviteToken: inviteToken || undefined,
        }),
      });
      if (res.status === 409) {
        setConfirmation({ duplicate: true });
      } else if (res.status === 201) {
        const json = (await res.json().catch(() => ({}))) as { report?: { id?: unknown } };
        const reportId = json?.report?.id;
        setConfirmation({ duplicate: false, id: typeof reportId === "string" ? reportId : undefined });
      } else {
        const message = {
          401: "Your session ended. Sign in again to submit a report.",
          404: "This item is no longer available to report.",
          429: "You’ve submitted too many reports. Try again later.",
        }[res.status as 401 | 404 | 429];
        setError(message ?? "Unable to submit the report. Try again or contact support.");
        return;
      }
      setDetails("");
      setReason("");
    } catch {
      setError("Unable to connect. Try again or contact support.");
    } finally {
      setSubmitting(false);
    }
  }

  if (confirmation) {
    return (
      <div ref={receipt} tabIndex={-1} className="space-y-1 text-xs text-emerald-300">
        <p role="status">
          {confirmation.duplicate
            ? "You already have an open report for this item."
            : "Report received for moderation review."}
        </p>
        {confirmation.id && <p>Report reference {confirmation.id}</p>}
        <a className="underline" href="/moderation#contact" referrerPolicy="no-referrer">Follow up with support</a>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <button
        ref={trigger}
        type="button"
        onClick={() => open ? close() : setOpen(true)}
        disabled={submitting}
        aria-expanded={open}
        aria-controls={open ? `${id}-form` : undefined}
        className="inline-flex min-h-6 items-center gap-1 rounded-md px-2 py-1 text-xs text-slate-300 hover:text-rose-300 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
      >
        <Flag size={13} aria-hidden="true" />
        {label}
      </button>

      {open && (
        <form
          id={`${id}-form`}
          aria-labelledby={`${id}-title`}
          onSubmit={handleSubmit}
          onKeyDown={(e) => {
            if (e.key === "Escape" && !submitting) {
              e.preventDefault();
              close();
            }
          }}
          className="mt-2 w-full max-w-md space-y-2.5 rounded-xl border border-slate-700 bg-[#0d111a] p-3.5 text-left"
        >
          <p id={`${id}-title`} className="text-xs font-semibold text-slate-200">{label}</p>
          {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
          <div>
            <label htmlFor={`${id}-reason`} className="text-xs text-slate-200">Reason</label>
            <select
              ref={reasonField}
              id={`${id}-reason`}
              required
              disabled={submitting}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="block w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100"
            >
              <option value="" disabled>Choose a reason</option>
              {REASON_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{option.label}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-details`} className="text-xs text-slate-200">Details (10–1,000 characters)</label>
            <p id={`${id}-hint`} className="mb-1 text-xs text-slate-300">
              Describe what moderators should look for. Leave out passwords, access tokens, private links, and personal information.{" "}
              <a href="/moderation#how-to-report" target="_blank" rel="noopener noreferrer" className="underline">Flagging guidelines (opens in a new tab)</a>
            </p>
            <textarea
              id={`${id}-details`}
              aria-describedby={`${id}-hint`}
              rows={3}
              minLength={10}
              maxLength={1000}
              required
              disabled={submitting}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              className="block w-full rounded-lg border border-slate-700 bg-[#07090e] px-2.5 py-1.5 text-xs text-slate-100"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg border border-rose-400/50 bg-rose-400/15 px-3 py-1 text-xs font-semibold text-rose-200 hover:bg-rose-400/25 disabled:opacity-60"
            >
              {submitting ? "Submitting…" : "Submit report"}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={close}
              className="rounded-lg px-2.5 py-1 text-xs text-slate-300 hover:text-slate-200"
            >
              Cancel
            </button>
          </div>
          <p className="text-xs text-slate-300">
            Trouble reporting? <a href="/moderation#contact" referrerPolicy="no-referrer" className="underline">Other ways to report</a>.
          </p>
        </form>
      )}
    </div>
  );
}
