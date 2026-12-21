import { buildProposalAnchorId } from "@/lib/account-summary";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AdminModerationPanel } from "@/components/AdminModerationPanel";
import type { AbuseReportStatusValue } from "@/lib/abuse-reports-service";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { db } from "@/lib/db";

const PAGE_SIZE = 25;
const STATUS_LABELS: Record<AbuseReportStatusValue, string> = {
  OPEN: "Open",
  REVIEWED_DISMISSED: "Dismissed",
  ACTION_TAKEN: "Action recorded",
};

interface AdminModerationPageProps {
  searchParams: Promise<{
    status?: string | string[];
    after?: string | string[];
    before?: string | string[];
  }>;
}

function reviewHref(slug: string | undefined, type: string, id: string) {
  if (!slug || !/^[a-z0-9-]+$/.test(slug)) return null;
  const path = "/projects/" + encodeURIComponent(slug);
  if (!/^[a-zA-Z0-9_-]{1,160}$/.test(id)) return path;
  if (type === "SOLUTION") return path + "#" + buildProposalAnchorId(id);
  if (type === "COMMENT" || type === "PLEDGE" || type === "IMAGE") {
    return path + "#" + type.toLowerCase() + "-" + id;
  }
  return path;
}

function queueHref(status: AbuseReportStatusValue, cursor?: { direction: "after" | "before"; id: string }) {
  const query = new URLSearchParams({ status });
  if (cursor) query.set(cursor.direction, cursor.id);
  return `/admin/moderation?${query}`;
}

export default async function AdminModerationPage({ searchParams }: AdminModerationPageProps) {
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!user) {
    redirect("/signin?returnTo=/admin/moderation");
  }
  if (user.role !== "ADMIN") {
    return (
      <div className="mx-auto max-w-2xl rounded-2xl border border-rose-400/35 bg-[#111725] p-8 text-center">
        <h1 className="text-xl font-bold text-slate-100">Admin Access Required</h1>
        <p className="mt-2 text-sm text-slate-400">
          This moderation queue is restricted to platform administrators.
        </p>
      </div>
    );
  }

  const query = await searchParams;
  const status = query.status === "REVIEWED_DISMISSED" || query.status === "ACTION_TAKEN" ? query.status : "OPEN";
  const cursorId = typeof query.before === "string" ? query.before : query.after;
  const cursor = typeof cursorId === "string" && /^[a-z0-9_-]{1,128}$/i.test(cursorId)
    ? await db.abuseReport.findUnique({ where: { id: cursorId }, select: { id: true, createdAt: true } })
    : null;
  const backwards = Boolean(cursor && typeof query.before === "string");
  const direction = backwards ? "desc" : "asc";

  const [rows, auditLogs] = await Promise.all([
    db.abuseReport.findMany({
      where: {
        status,
        ...(cursor && {
          OR: [
            { createdAt: backwards ? { lt: cursor.createdAt } : { gt: cursor.createdAt } },
            { createdAt: cursor.createdAt, id: backwards ? { lt: cursor.id } : { gt: cursor.id } },
          ],
        }),
      },
      orderBy: [{ createdAt: direction }, { id: direction }],
      take: PAGE_SIZE + 1,
      select: {
        id: true,
        targetType: true,
        targetId: true,
        reason: true,
        details: true,
        status: true,
        resolutionNote: true,
        createdAt: true,
        project: { select: { slug: true } },
        notice: { select: { attempts: true, acceptedAt: true } },
      },
    }),
    db.moderationAuditLog.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 25,
      include: { actor: { select: { email: true } } },
    }),
  ]);

  const reports = rows.slice(0, PAGE_SIZE);
  if (backwards) reports.reverse();
  const first = reports[0];
  const last = reports[reports.length - 1];
  const hasEarlier = backwards ? rows.length > PAGE_SIZE : Boolean(cursor);
  const hasLater = backwards ? Boolean(cursor) : rows.length > PAGE_SIZE;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-100">Admin Moderation Queue</h1>
        <p className="text-sm leading-relaxed text-slate-400">
          Review the oldest flags first. Dismissing a flag or recording a completed action closes it and adds
          your resolution note to the audit log. Both actions leave the reported content in place.
        </p>
      </div>

      <nav aria-label="Filter flags by status" className="flex flex-wrap gap-3 text-sm">
        {(Object.keys(STATUS_LABELS) as AbuseReportStatusValue[]).map((filter) => (
          <Link
            key={filter}
            href={queueHref(filter)}
            aria-current={status === filter ? "page" : undefined}
            className={status === filter ? "font-semibold text-sky-300 underline" : "text-slate-300 hover:underline"}
          >
            {STATUS_LABELS[filter]}
          </Link>
        ))}
      </nav>

      <AdminModerationPanel
        reports={reports.map((r) => ({
          id: r.id,
          targetType: r.targetType,
          targetId: r.targetId,
          reason: r.reason,
          details: r.details,
          status: r.status,
          resolutionNote: r.resolutionNote,
          createdAt: r.createdAt.toISOString(),
          projectHref: reviewHref(r.project?.slug, r.targetType, r.targetId),
          notice: r.notice ? { accepted: Boolean(r.notice.acceptedAt), attempts: r.notice.attempts } : null,
        }))}
        pagination={(
          <nav aria-label="Flag pages" className="flex flex-wrap gap-4 text-sm text-sky-300">
            {cursor && <Link className="underline" href={queueHref(status)}>First page</Link>}
            {first && hasEarlier && (
              <Link className="underline" href={queueHref(status, { direction: "before", id: first.id })}>
                Previous page
              </Link>
            )}
            {last && hasLater && (
              <Link className="underline" href={queueHref(status, { direction: "after", id: last.id })}>
                Next page
              </Link>
            )}
          </nav>
        )}
        auditLogs={auditLogs.map((a) => ({
          id: a.id,
          reportId: a.reportId,
          action: a.action,
          targetType: a.targetType,
          targetId: a.targetId,
          reason: a.reason,
          createdAt: a.createdAt.toISOString(),
          actorEmail: a.actor.email,
        }))}
      />
    </div>
  );
}
