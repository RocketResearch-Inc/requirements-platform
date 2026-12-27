import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { UserAvatar } from "@/components/UserAvatar";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { resolveEarnedCompletionBadge } from "@/lib/completion-badges";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import { publicFeedWhere, publicPortfolioWhere } from "@/lib/feed-selection";
import { publicAuthor, publicPin } from "@/lib/member-display";

interface MemberProfilePageProps {
  params: Promise<{ username: string }>;
}

const VALID_HANDLE_RE = /^[a-z0-9](?:[a-z0-9_-]{1,28}[a-z0-9])$/;

function normalizeHandleParam(raw: string): string | null {
  const cleaned = decodeURIComponent(raw).trim().replace(/^@/, "").toLowerCase();
  return VALID_HANDLE_RE.test(cleaned) ? cleaned : null;
}

async function loadPublicMember(handle: string) {
  const member = await db.user
    .findUnique({
      where: { username: handle, ...publicPortfolioWhere },
      select: {
        id: true,
        username: true,
        name: true,
        bio: true,
        image: true,
        showProBadge: true,
        pinnedSolutionId: true,
        createdAt: true,
        betaRemoval: { select: { userId: true } },
        subscriptions: {
          where: { status: "ACTIVE" },
          select: { plan: true, status: true, currentPeriodEnd: true },
        },
        projects: {
          where: publicFeedWhere,
          orderBy: [{ voteCount: "desc" }, { createdAt: "desc" }],
          take: 30,
          select: {
            id: true,
            slug: true,
            title: true,
            description: true,
            status: true,
            voteCount: true,
            tags: true,
            createdAt: true,
            _count: { select: { requirements: true, solutions: true } },
          },
        },
        solutions: {
          where: {
            status: "ACCEPTED",
            project: { visibility: "PUBLIC", status: "ACCEPTED" },
          },
          orderBy: { updatedAt: "desc" },
          take: 30,
          select: {
            id: true,
            summary: true,
            deliverableUrl: true,
            repositoryUrl: true,
            updatedAt: true,
            project: {
              select: { slug: true, title: true, visibility: true },
            },
          },
        },
      },
    })
    .catch(() => null);

  if (!member || !member.username || member.betaRemoval ||
      (!member.projects.length && !member.solutions.length)) return null;
  return member;
}

export async function generateMetadata({ params }: MemberProfilePageProps): Promise<Metadata> {
  const { username } = await params;
  const config = getConfig();
  const viewer = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(viewer, config)) {
    return { title: `Member Profile — ${config.appName}` };
  }

  const handle = normalizeHandleParam(username);
  if (!handle) {
    return { title: `Member Not Found — ${config.appName}`, robots: { index: false, follow: false } };
  }

  const member = await loadPublicMember(handle);
  if (!member) {
    return { title: `Member Not Found — ${config.appName}`, robots: { index: false, follow: false } };
  }

  const title = `@${member.username} — ${config.appName}`;
  const description =
    member.bio?.trim() ||
    `${member.name ?? `@${member.username}`} on ${config.appName} — ${member.projects.length} public specs and ${member.solutions.length} accepted solutions.`;
  const canonicalPath = `/u/${encodeURIComponent(member.username!)}`;
  return {
    title,
    description: description.slice(0, 160),
    alternates: { canonical: canonicalPath },
    openGraph: {
      type: "profile",
      title,
      description: description.slice(0, 160),
      url: canonicalPath,
      images: [{ url: "/og-card.png", width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description: description.slice(0, 160),
      images: ["/og-card.png"],
    },
  };
}

export default async function MemberProfilePage({ params }: MemberProfilePageProps) {
  const { username } = await params;
  const config = getConfig();
  const viewer = await getCurrentEntitlementUser().catch(() => null);
  const handle = normalizeHandleParam(username);

  if (!canBrowsePublic(viewer, config)) {
    const returnTo = handle ? `/u/${encodeURIComponent(handle)}` : "/";
    redirect(`/signin?returnTo=${encodeURIComponent(returnTo)}`);
  }

  if (!handle) notFound();
  const member = await loadPublicMember(handle);
  if (!member || !member.username) notFound();

  const now = new Date();
  const display = publicAuthor(member, now);
  const completionBadge = resolveEarnedCompletionBadge(member.solutions.length);
  const totalVotesReceived = member.projects.reduce((sum, p) => sum + p.voteCount, 0);

  const pinnedRaw = member.pinnedSolutionId
    ? member.solutions.find((s) => s.id === member.pinnedSolutionId)
    : null;
  const pinnedShowcase = pinnedRaw
    ? publicPin(
        member,
        {
          id: pinnedRaw.id,
          authorId: member.id,
          status: "ACCEPTED",
          summary: pinnedRaw.summary,
          project: {
            visibility: pinnedRaw.project.visibility,
            slug: pinnedRaw.project.slug,
            title: pinnedRaw.project.title,
          },
        },
        now,
      )
    : null;

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <nav aria-label="Breadcrumb" className="text-xs text-slate-400">
        <Link href="/explore" className="hover:text-sky-300">
          ← Back to Explore
        </Link>
      </nav>

      <section className="rounded-2xl border border-slate-800 bg-[#111725] p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <UserAvatar image={display.image} label={member.username} size="lg" />
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-extrabold tracking-tight text-slate-100">
                  {member.name?.trim() || `@${member.username}`}
                </h1>
                <span className="font-mono text-sm text-slate-400">@{member.username}</span>
                {display.proBadge && (
                  <span className="rounded-full border border-sky-400/35 bg-sky-400/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-sky-300">
                    Pro Supporter
                  </span>
                )}
                {completionBadge.level !== "NONE" && (
                  <span
                    title={completionBadge.description}
                    className="rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300"
                  >
                    {completionBadge.label}
                  </span>
                )}
              </div>
              {member.bio && (
                <p className="max-w-2xl whitespace-pre-wrap break-words text-sm text-slate-300">
                  {member.bio}
                </p>
              )}
              <p className="font-mono text-xs text-slate-500">
                Member since {member.createdAt.toLocaleDateString("en-US", { month: "short", year: "numeric" })}
              </p>
            </div>
          </div>

          {viewer?.id === member.id && (
            <Link
              href="/account"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
            >
              Edit Profile
            </Link>
          )}
        </div>

        <dl className="mt-5 grid grid-cols-3 gap-3 border-t border-slate-800/80 pt-4 text-center sm:max-w-md sm:text-left">
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Public Specs</dt>
            <dd className="mt-0.5 font-mono text-lg font-bold text-slate-100">{member.projects.length}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Accepted Solutions</dt>
            <dd className="mt-0.5 font-mono text-lg font-bold text-emerald-300">{member.solutions.length}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase tracking-wide text-slate-500">Votes Received</dt>
            <dd className="mt-0.5 font-mono text-lg font-bold text-sky-300">{totalVotesReceived}</dd>
          </div>
        </dl>
      </section>

      {pinnedShowcase && pinnedRaw && (
        <section className="rounded-2xl border border-emerald-400/35 bg-emerald-400/5 p-5">
          <div className="font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
            Pinned Accepted Solution
          </div>
          <Link
            href={pinnedShowcase.href}
            className="mt-1.5 block text-base font-bold text-slate-100 hover:text-sky-300"
          >
            {pinnedShowcase.title}
          </Link>
          <p className="mt-1 text-sm text-slate-300">{pinnedRaw.summary}</p>
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-base font-bold text-slate-100">
          Accepted Public Solutions ({member.solutions.length})
        </h2>
        {member.solutions.length === 0 ? (
          <p className="rounded-xl border border-slate-800 bg-[#111725] p-4 text-sm text-slate-400">
            No accepted public solutions yet.
          </p>
        ) : (
          <ul className="space-y-3">
            {member.solutions.map((sol) => (
              <li key={sol.id} className="rounded-xl border border-slate-800 bg-[#111725] p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={`/projects/${encodeURIComponent(sol.project.slug)}#proposal-${encodeURIComponent(sol.id)}`}
                    className="text-sm font-bold text-slate-100 hover:text-sky-300"
                  >
                    {sol.project.title}
                  </Link>
                  <span className="rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                    ACCEPTED
                  </span>
                </div>
                <p className="text-sm text-slate-300">{sol.summary}</p>
                {(sol.deliverableUrl || sol.repositoryUrl) && (
                  <div className="flex flex-wrap gap-3 text-xs">
                    {sol.deliverableUrl && (
                      <a
                        href={sol.deliverableUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="text-sky-300 underline hover:text-sky-200"
                      >
                        Deliverable ↗
                      </a>
                    )}
                    {sol.repositoryUrl && (
                      <a
                        href={sol.repositoryUrl}
                        target="_blank"
                        rel="noopener noreferrer nofollow"
                        className="text-sky-300 underline hover:text-sky-200"
                      >
                        Repository ↗
                      </a>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-base font-bold text-slate-100">
          Public Requirements Specs ({member.projects.length})
        </h2>
        {member.projects.length === 0 ? (
          <p className="rounded-xl border border-slate-800 bg-[#111725] p-4 text-sm text-slate-400">
            No public requirement specs posted yet.
          </p>
        ) : (
          <ul className="space-y-3">
            {member.projects.map((proj) => (
              <li key={proj.id} className="rounded-xl border border-slate-800 bg-[#111725] p-4 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Link
                    href={`/projects/${encodeURIComponent(proj.slug)}`}
                    className="text-sm font-bold text-slate-100 hover:text-sky-300"
                  >
                    {proj.title}
                  </Link>
                  <span className="font-mono text-xs text-slate-400">
                    ▲ {proj.voteCount} · {proj._count.requirements} reqs · {proj._count.solutions} solutions · {proj.status}
                  </span>
                </div>
                <p className="line-clamp-2 text-xs text-slate-400">{proj.description}</p>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
