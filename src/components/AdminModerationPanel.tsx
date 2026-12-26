"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition, type ReactNode } from "react";
import type {
  AbuseReportRecord,
  ImplementedModerationAction,
  ModerationAuditRecord,
} from "@/lib/abuse-reports-service";

const ACTION_LABELS: Record<ImplementedModerationAction, string> = {
  DISMISS_REPORT: "Dismiss flag",
  RECORD_ACTION: "Record completed action",
  HIDE_IMAGE: "Hide image (quarantine)",
  CANCEL_PROJECT: "Cancel project",
  REMOVE_AUTHOR: "Revoke author access",
};

const AUDIT_ACTION_LABELS: Record<ImplementedModerationAction, string> = {
  DISMISS_REPORT: "Flag dismissed",
  RECORD_ACTION: "Completed action recorded",
  HIDE_IMAGE: "Image hidden (evidence preserved)",
  CANCEL_PROJECT: "Project cancelled",
  REMOVE_AUTHOR: "Author access revoked",
};

function availableActionsForTarget(targetType: AbuseReportRecord["targetType"]): ImplementedModerationAction[] {
  return [
    "DISMISS_REPORT",
    "RECORD_ACTION",
    ...(targetType === "IMAGE" ? (["HIDE_IMAGE"] as const) : []),
    ...(targetType === "PROJECT" ? (["CANCEL_PROJECT"] as const) : []),
    "REMOVE_AUTHOR",
  ];
}

export type ModerationQueueItem = Pick<AbuseReportRecord,
  "id" | "targetType" | "targetId" | "reason" | "details" | "status" | "resolutionNote"
> & {
  createdAt: string;
  projectHref: string | null;
  notice: { accepted: boolean; attempts: number } | null;
};

export type ModerationAuditItem = Pick<ModerationAuditRecord,
  "id" | "reportId" | "action" | "targetType" | "targetId" | "reason"
> & {
  createdAt: string;
  actorEmail: string;
};

interface AdminModerationPanelProps {
  reports: ModerationQueueItem[];
  auditLogs: ModerationAuditItem[];
  pagination: ReactNode;
}

function supportNoticeLabel(notice: ModerationQueueItem["notice"], open: boolean) {
  if (!notice) return "No queued notice";
  if (notice.accepted) return "Accepted by email service";
  if (!open) return "Closed without confirmed acceptance";
  return notice.attempts > 0 ? "Awaiting confirmation or retry" : "Queued";
}

export function AdminModerationPanel({ reports, auditLogs, pagination }: AdminModerationPanelProps) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [notesById, setNotesById] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<{ reportId: string; message: string } | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  async function runAction(reportId: string, action: ImplementedModerationAction) {
    setError(null);
    setStatusMessage(null);
    const note = (notesById[reportId] ?? "").trim();
    if (note.length < 5 || note.length > 1000) {
      setError({ reportId, message: "Enter a resolution note between 5 and 1000 characters." });
      return;
    }

    setBusyId(reportId);
    try {
      const res = await fetch(`/api/reports/${encodeURIComponent(reportId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, resolutionNote: note }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setError({ reportId, message: json.error ?? "Could not save the moderation action." });
        return;
      }
      setStatusMessage(`${AUDIT_ACTION_LABELS[action]} for flag ${reportId}.`);
      setNotesById((prev) => {
        const updated = { ...prev };
        delete updated[reportId];
        return updated;
      });
      startTransition(() => router.refresh());
    } catch {
      setError({ reportId, message: "Could not reach the moderation service. Try again." });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div role="status">
        {statusMessage && (
          <p className="rounded-xl border border-emerald-400/40 bg-emerald-400/10 p-3 text-sm text-emerald-200">
            {statusMessage}
          </p>
        )}
      </div>

      <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5">
        <h2 className="text-base font-bold text-slate-100">Flags on this page ({reports.length})</h2>
        {reports.length === 0 ? (
          <p className="text-sm text-slate-400">There are no flags on this page.</p>
        ) : (
          <ul className="space-y-3">
            {reports.map((rep) => (
              <li key={rep.id} className="space-y-2.5 rounded-xl border border-slate-800 bg-[#0d111a] p-4">
                <p className="break-words font-semibold text-slate-200">
                  {rep.targetType} · {rep.reason.replaceAll("_", " ").toLowerCase()}
                </p>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-400">
                  <span>Flag reference <code className="break-all">{rep.id}</code></span>
                  <span>Target ID <code className="break-all">{rep.targetId}</code></span>
                  <time dateTime={rep.createdAt}>{new Date(rep.createdAt).toUTCString()}</time>
                </div>
                {rep.projectHref && (
                  <Link href={rep.projectHref} prefetch={false} className="inline-block text-sm text-sky-300 underline">
                    Review reported {rep.targetType === "SOLUTION" ? "proposal" : rep.targetType.toLowerCase()} for flag {rep.id}
                  </Link>
                )}
                <p className="whitespace-pre-wrap break-words text-sm text-slate-300">{rep.details}</p>
                <p className="text-xs text-slate-400">Support notification · {supportNoticeLabel(rep.notice, rep.status === "OPEN")}</p>

                {rep.status === "OPEN" ? (
                  <div className="space-y-2 border-t border-slate-800 pt-2.5">
                    <label htmlFor={`note-${rep.id}`} className="block text-sm font-semibold text-slate-200">
                      Resolution note (required)
                    </label>
                    <p id={`note-help-${rep.id}`} className="text-xs text-slate-400">
                      Enter 5–1000 characters explaining the dismissal or describing the action already completed
                      outside this queue. The note is saved to the audit log. Omit private details and links.
                    </p>
                    <textarea
                      id={`note-${rep.id}`}
                      aria-describedby={error?.reportId === rep.id
                        ? `note-help-${rep.id} note-error-${rep.id}`
                        : `note-help-${rep.id}`}
                      rows={3}
                      maxLength={1000}
                      required
                      value={notesById[rep.id] ?? ""}
                      onChange={(e) => setNotesById((prev) => ({ ...prev, [rep.id]: e.target.value }))}
                      className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
                    />
                    {error?.reportId === rep.id && (
                      <p id={`note-error-${rep.id}`} role="alert" className="text-sm text-rose-200">{error.message}</p>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {availableActionsForTarget(rep.targetType).map((action) => (
                        <button
                          key={action}
                          type="button"
                          disabled={busyId !== null || refreshing}
                          onClick={() => runAction(rep.id, action)}
                          className={`rounded-lg border px-3 py-1 text-sm font-semibold disabled:opacity-60 ${
                            action === "REMOVE_AUTHOR" || action === "CANCEL_PROJECT"
                              ? "border-rose-500/40 bg-rose-500/10 text-rose-200 hover:border-rose-400/70"
                              : "border-slate-700 bg-slate-900 text-slate-200 hover:border-sky-400/50"
                          }`}
                        >
                          {ACTION_LABELS[action]}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  rep.resolutionNote && (
                    <p className="whitespace-pre-wrap break-words border-t border-slate-800 pt-2 text-sm text-slate-300">
                      <span className="font-semibold">Resolution note</span> · {rep.resolutionNote}
                    </p>
                  )
                )}
              </li>
            ))}
          </ul>
        )}
        {pagination}
      </section>

      <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-5">
        <h2 className="text-base font-bold text-slate-100">Recent moderation audit entries</h2>
        {auditLogs.length === 0 ? (
          <p className="text-sm text-slate-400">No moderation actions logged yet.</p>
        ) : (
          <ul className="space-y-2 text-sm text-slate-300">
            {auditLogs.map((log) => (
              <li key={log.id} className="space-y-1 rounded-lg border border-slate-800 bg-[#0d111a] p-3">
                <p>
                  <span className="font-semibold text-sky-300">{AUDIT_ACTION_LABELS[log.action]}</span>
                  {" · "}{log.actorEmail}{" · "}
                  <time dateTime={log.createdAt}>{new Date(log.createdAt).toUTCString()}</time>
                </p>
                <p className="break-words text-xs text-slate-400">
                  {log.reportId && <>Flag reference <code>{log.reportId}</code> · </>}
                  {log.targetType} <code>{log.targetId}</code>
                </p>
                <p className="whitespace-pre-wrap break-words">{log.reason}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
