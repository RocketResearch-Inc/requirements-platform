import { ArrowUp, CheckCircle2, Clock3, Coins, ExternalLink, ListChecks, MessageSquare, MoreHorizontal, Search, Sparkles, TrendingUp } from "lucide-react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ComposerModalButton } from "@/components/ComposerModal";
import { DismissibleFeedGuidance } from "@/components/DismissibleFeedGuidance";
import { ProjectPrint } from "@/components/ProjectPrint";
import { ReportButton } from "@/components/ReportButton";
import { UserAvatar } from "@/components/UserAvatar";
import { VoteButton } from "@/components/VoteButton";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { formatBountyListLabel, isSimulatedBounty } from "@/lib/bounty-display";
import { resolveEarnedCompletionBadge } from "@/lib/completion-badges";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { previewEnabled } from "@/lib/design-preview";
import {
  canAccessFeed,
  canUseProFeatures,
  canVoteOnProject,
} from "@/lib/entitlements";
import { buildProjectImageUrl, getDemoSampleIllustration } from "@/lib/images-service";
import { buildFeedHref, buildSavedFilterHref, parseFeedQuery, type FeedSearchParams } from "@/lib/feed-query";
import { DEFAULT_FEED_PAGE_SIZE, paginateFeedItems, publicFeedWhere, selectFeedIds } from "@/lib/feed-selection";
import { displayAuthorSelect, featuredWhere, publicAuthor } from "@/lib/member-display";
import { hasActiveFundedBounty, rankPublicFeed, type FeedSort } from "@/lib/ranking";
import { buildSiteGraphJsonLd, serializeJsonLd } from "@/lib/json-ld";
import { site } from "@/lib/site";
import { formatRelativeTime } from "@/lib/time-format";
import { sanitizeReturnPath } from "@/lib/validation";

export interface ExploreFeedProps {
  searchParams: Promise<FeedSearchParams>;
  basePath: "/" | "/explore";
}

const sortIcons = { trending: TrendingUp, top: ArrowUp, newest: Clock3, bounties: Coins };

export async function ExploreFeed({ searchParams, basePath }: ExploreFeedProps) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  const search = parseFeedQuery(await searchParams);
  const { sort, status, query, tags } = search;
  const requestedPath = sanitizeReturnPath(buildFeedHref(basePath, search), basePath);
  if (!canAccessFeed(user, config)) {
    redirect(`/signin?returnTo=${encodeURIComponent(requestedPath)}`);
  }

  const billingEnabled = config.platformMode === "hosted" && config.billingProvider === "mock";
  const now = new Date();

  const projects = await selectFeedIds(search, now, (args) => db.project.findMany(args))
    .then((ids) =>
      ids.length === 0
        ? []
        : db.project.findMany({
            where: { ...publicFeedWhere, id: { in: ids } },
            orderBy: { id: "asc" },
            include: {
              author: { select: displayAuthorSelect },
              requirements: {
                orderBy: { order: "asc" },
                select: { id: true, priority: true },
              },
              bounty: {
                select: { amountCents: true, currency: true, status: true, provider: true },
              },
              votes: user
                ? {
                    where: { userId: user.id },
                    select: { userId: true },
                  }
                : false,
              _count: {
                select: { solutions: true, servicePledges: true, stars: true, images: true },
              },
              images: {
                where: { hiddenAt: null },
                orderBy: { order: "asc" },
                take: 1,
                select: { id: true, altText: true },
              },
              acceptedSolution: {
                select: {
                  id: true,
                  deliverableUrl: true,
                  author: { select: { username: true, name: true, image: true } },
                },
              },
            },
          }),
    )
    .catch((err: unknown) => {
      const code = typeof err === "object" && err && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
      if (code) console.error(`[explore-feed] project load failed (${code})`);
      return null;
    });

  if (projects === null) {
    return (
      <section role="alert" className="space-y-3 rounded-2xl border p-6">
        <h1 className="text-lg font-bold">The {config.appName} Feed couldn’t load</h1>
        <a href={requestedPath} className="underline">Try again</a>
      </section>
    );
  }

  // Run lightweight secondary queries sequentially to keep connection pool pressure minimal
  // under tight PostgreSQL role CONNECTION LIMITs.
  const featuredProject =
    config.platformMode === "hosted"
      ? await db.project
          .findFirst({
            where: featuredWhere(now),
            orderBy: { featuredUntil: "desc" },
            select: {
              id: true,
              authorId: true,
              slug: true,
              title: true,
              voteCount: true,
              featuredUntil: true,
            },
          })
          .catch(() => null)
      : null;

  const userSavedFilters =
    user && canUseProFeatures(user)
      ? await db.savedFilter
          .findMany({
            where: { userId: user.id },
            orderBy: { createdAt: "desc" },
            take: 8,
          })
          .catch(() => [])
      : [];

  // Public-only requester-accepted counts per author (strictly excludes private projects).
  const authorIds = [...new Set(projects.map((p) => p.author.id))];
  const publicAcceptedRows =
    authorIds.length > 0
      ? await db.solution
          .groupBy({
            by: ["authorId"],
            where: {
              authorId: { in: authorIds },
              status: "ACCEPTED",
              project: { visibility: "PUBLIC" },
            },
            _count: { _all: true },
          })
          .catch(() => [])
      : [];
  const publicAcceptedByUser = new Map<string, number>(
    publicAcceptedRows.map((row) => [row.authorId, row._count._all]),
  );

  // Single lightweight GROUP BY for accepted-solution MET counts (avoids nested responses join).
  const acceptedSolutionIds = [
    ...new Set(
      projects
        .filter((p) => p.status === "ACCEPTED" && p.acceptedSolution?.id)
        .map((p) => p.acceptedSolution!.id),
    ),
  ];
  const acceptedMetRows =
    acceptedSolutionIds.length > 0 && typeof db.solutionRequirementResponse?.groupBy === "function"
      ? await db.solutionRequirementResponse
          .groupBy({
            by: ["solutionId"],
            where: {
              solutionId: { in: acceptedSolutionIds },
              status: "MET",
            },
            _count: { _all: true },
          })
          .catch(() => [])
      : [];
  const acceptedMetBySolution = new Map<string, number>(
    acceptedMetRows.map((row) => [row.solutionId, row._count._all]),
  );

  const rankedAll = rankPublicFeed(
    projects.map((p) => ({
      ...p,
      bountyAmountCents: p.bounty?.amountCents ?? 0,
      bountyStatus: p.bounty?.status ?? null,
      viewerHasVoted: Array.isArray(p.votes) && p.votes.length > 0,
    })),
    sort,
    now,
    search,
  );
  const { items: ranked, pagination } = paginateFeedItems(rankedAll, search.page, DEFAULT_FEED_PAGE_SIZE);

  const tabs: Array<{ id: FeedSort; label: string }> = [
    { id: "trending", label: "Trending" },
    { id: "top", label: "Most Voted" },
    { id: "newest", label: "Newest" },
    ...(billingEnabled ? [{ id: "bounties" as const, label: "With Rewards" }] : []),
  ];

  const preview = previewEnabled(config.appUrl);
  const isSyntheticDemo =
    config.authDevLogin || (config.platformMode === "hosted" && config.billingProvider === "mock");
  const isMockBilling = config.billingProvider === "mock";

  const topics = new Map<string, number>();
  let totalOpenCount = 0;
  let totalFundedRewards = 0;
  let totalSolutionsCount = 0;
  let totalServicePledges = 0;
  for (const project of projects) {
    if (project.status === "OPEN" || project.status === "EVALUATING") totalOpenCount += 1;
    if (project.bounty?.status === "FUNDED") totalFundedRewards += 1;
    totalSolutionsCount += project._count.solutions;
    totalServicePledges += project._count.servicePledges;
    for (const topic of project.tags) topics.set(topic, (topics.get(topic) ?? 0) + 1);
  }
  const showRewardsStat = billingEnabled || config.bountyPayoutsEnabled || totalFundedRewards > 0;
  const popular = [...topics].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([name]) => name);
  for (const tag of tags) if (!popular.includes(tag)) popular.unshift(tag);

  const baseUrl = config.appUrl.replace(/\/+$/, "");
  const websiteJsonLd =
    basePath === "/" &&
    !config.allowReadOnlyPreview &&
    !config.requireAuthToBrowse &&
    (!config.restrictedBeta || config.selfEnrollBeta) &&
    /^https?:\/\//.test(baseUrl)
      ? serializeJsonLd(
          buildSiteGraphJsonLd({
            appUrl: baseUrl,
            appName: config.appName,
            description: site.description,
            featureList: [
              "Structured Must-Have and Nice-to-Have software requirements",
              "Community voting and public spec discovery",
              "1-click AI coding agent Markdown and portable JSON spec export",
              "Requirement-by-requirement solution coverage matrix",
              "Safe --dry-run local/CI acceptance harness export",
              "Private invite-only project specifications",
            ],
          }),
        )
      : null;

  return (
    <div className="discovery space-y-5">
      {websiteJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: websiteJsonLd }}
        />
      )}
      {basePath !== "/" && <h1 className="sr-only">{config.appName} Feed</h1>}

      <div className="feed-tools flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-3">
        <div className="feed-sorts-bar flex flex-wrap items-center gap-2">
          <nav aria-label="Sort public projects" className="feed-sorts flex flex-wrap gap-1.5">
            {tabs.map((tab) => {
              const href = buildFeedHref(basePath, { ...search, sort: tab.id, page: 1 });
              const active = sort === tab.id;
              const Icon = sortIcons[tab.id];
              return (
                <Link
                  key={tab.id}
                  aria-current={active ? "page" : undefined}
                  href={href}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                    active
                      ? "bg-slate-800 text-sky-300 ring-1 ring-sky-400/30"
                      : "text-slate-400 hover:text-slate-100"
                  }`}
                >
                  <Icon className="preview-icon" size={15} aria-hidden="true" />
                  {tab.label}
                </Link>
              );
            })}
          </nav>

          <nav aria-label="Filter by project status" className="flex items-center gap-1 sm:border-l sm:border-slate-800 sm:pl-2">
            {(
              [
                { id: "all", label: "All" },
                { id: "open", label: "Open" },
                { id: "accepted", label: "Accepted" },
              ] as const
            ).map((opt) => {
              const href = buildFeedHref(basePath, { ...search, status: opt.id, page: 1 });
              const active = status === opt.id;
              return (
                <Link
                  key={opt.id}
                  aria-current={active ? "page" : undefined}
                  href={href}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold ${
                    active
                      ? "bg-emerald-400/15 text-emerald-300 ring-1 ring-emerald-400/35"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {opt.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <form role="search" method="GET" action={basePath} className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="sort" value={sort === "bounties" ? "rewards" : sort} />
          {status !== "all" && <input type="hidden" name="status" value={status} />}
          {tags.map((tag) => <input key={tag} type="hidden" name="tag" value={tag} />)}
          <Search className="preview-icon" size={16} aria-hidden="true" />
          <input
            aria-label="Search public requirements"
            type="search"
            name="q"
            key={query}
            defaultValue={query}
            placeholder="Search requirements..."
            className="rounded-lg border border-slate-700 bg-[#07090e] px-3 py-1.5 text-xs text-slate-100 focus:border-sky-400 focus:outline-none"
          />
          <button
            type="submit"
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/50"
          >
            Search
          </button>
          {(query || tags.length > 0 || status !== "all") && (
            <Link href={buildFeedHref(basePath, { sort })} className="text-xs text-slate-400 hover:text-slate-200">
              Clear
            </Link>
          )}
        </form>
      </div>

      {popular.length > 0 && (
        <nav className="feed-topics" aria-label="Filter by topic">
          {tags.length > 1 && <span className="break-all text-xs">All tags: {tags.join(", ")}</span>}
          {["", ...popular].map((topic) => (
            <Link
              key={topic}
              href={buildFeedHref(basePath, { sort, status, query, tags: topic ? [topic] : [] })}
              aria-current={(topic ? tags.includes(topic) : !tags.length) ? "page" : undefined}
            >
              {topic || "All topics"}
            </Link>
          ))}
        </nav>
      )}

      <aside aria-label="Community directory summary" className="community-rail">
        <div className="community-rail-card">
          <DismissibleFeedGuidance
            key={user?.id ?? "preview"}
            appName={config.appName}
            initialDismissed={Boolean(user?.feedInstructionsDismissedAt)}
            canPersist={Boolean(user)}
            renderPrimaryHeading={basePath === "/"}
          />
          {userSavedFilters.length > 0 && (
            <nav className="saved-views flex flex-wrap items-center gap-1.5 border-t border-slate-800/70 pt-2 text-[11px]" aria-label="Saved Pro filters">
              <span className="font-mono text-slate-500">Saved:</span>
              {userSavedFilters.map((sf) => (
                <Link
                  key={sf.id}
                  href={buildSavedFilterHref(sf)}
                  className="max-w-full break-words rounded-full border border-sky-400/35 bg-sky-400/10 px-2.5 py-0.5 font-medium text-sky-200 hover:bg-sky-400/20"
                >
                  {sf.name}
                </Link>
              ))}
            </nav>
          )}
          <dl className="community-rail-stats">
            <div>
              <dt>Specs shown</dt>
              <dd>{projects.length}</dd>
            </div>
            <div>
              <dt>Open / Review</dt>
              <dd>{totalOpenCount}</dd>
            </div>
            {showRewardsStat ? (
              <div>
                <dt>{isMockBilling ? "Mock Rewards" : "Rewards"}</dt>
                <dd>{totalFundedRewards}</dd>
              </div>
            ) : (
              <div>
                <dt>Solutions</dt>
                <dd>{totalSolutionsCount}</dd>
              </div>
            )}
            <div>
              <dt>Service Pledges</dt>
              <dd>{totalServicePledges}</dd>
            </div>
          </dl>
          {user ? (
            <div className="community-rail-actions">
              <ComposerModalButton className="community-rail-primary">
                + Post Requirements
              </ComposerModalButton>
              <Link href="/account" className="community-rail-secondary">
                My Account &amp; Pro Tools
              </Link>
            </div>
          ) : (
            <div className="community-rail-actions">
              <Link href={`/signin?returnTo=${encodeURIComponent(requestedPath)}`} className="community-rail-primary">
                Sign In to Post &amp; Vote
              </Link>
            </div>
          )}
          {config.platformMode === "self-hosted" && (
            <p className="border-t border-slate-800 pt-2.5 text-[11px] text-slate-400">
              Self-hosted edition
              {config.officialHostedUrl ? (
                <>
                  {" · "}
                  <a href={config.officialHostedUrl} target="_blank" rel="noreferrer" className="underline">
                    Official platform
                  </a>
                </>
              ) : null}
            </p>
          )}
        </div>
      </aside>

      <div className="feed-main min-w-0 space-y-4">
        {featuredProject && (
          <aside
            aria-label="Sponsored placement"
            className="simulated-placement rounded-2xl border border-dashed border-amber-400/45 bg-[#0d111a] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full border border-dashed border-amber-400/60 bg-amber-400/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-amber-200">
                  SPONSORED PLACEMENT · PRO FEATURED
                </span>
                <span className="text-xs text-slate-400">
                  Separated from organic ranking.
                </span>
              </div>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-3">
              <Link
                href={`/projects/${encodeURIComponent(featuredProject.slug)}`}
                className="text-sm font-bold text-slate-100 hover:text-sky-300"
              >
                {featuredProject.title}
              </Link>
              <span className="font-mono text-xs text-slate-500">
                {featuredProject.voteCount} organic votes
              </span>
              {user && user.id !== featuredProject.authorId && (
                <ReportButton targetType="PROJECT" targetId={featuredProject.id} />
              )}
            </div>
          </aside>
        )}

      {ranked.length === 0 ? (
        <div className="feed-empty rounded-2xl border border-slate-800 bg-[#111725] p-8 sm:p-10">
          {query || tags.length > 0 || sort === "bounties" || status !== "all" ? (
            <p className="text-center text-sm text-slate-300">
              No public requirements match these filters.{" "}
              <Link className="text-sky-300 underline" href={basePath}>
                Clear filters
              </Link>
            </p>
          ) : (
            <div className="mx-auto max-w-2xl space-y-5 text-center">
              <div className="space-y-2">
                <p className="font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
                  Requirements First
                </p>
                <h2 className="text-xl font-bold text-slate-100">
                  Turn clear needs into comparable solutions
                </h2>
                <p className="text-sm leading-relaxed text-slate-400">
                  No public requirements have been posted yet. Define what should be built with itemized
                  Must-Have and Nice-to-Have criteria, let members vote on shared needs, and evaluate deliverables
                  side by side.
                </p>
              </div>
              <div className="grid gap-3 text-left text-xs sm:grid-cols-3">
                <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
                  <div className="font-semibold text-slate-100">1. Post clear specs</div>
                  <p className="mt-1 text-slate-400">
                    Share public specs for community ranking, or keep requests private and invite specific builders.
                  </p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
                  <div className="font-semibold text-slate-100">2. Prioritize together</div>
                  <p className="mt-1 text-slate-400">
                    Members upvote public projects so builders can spot real shared demand.
                  </p>
                </div>
                <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
                  <div className="font-semibold text-slate-100">3. Compare &amp; accept</div>
                  <p className="mt-1 text-slate-400">
                    Review proposals mapped directly to your requirements, request revisions, and accept the best fit.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                {user ? (
                  <ComposerModalButton className="inline-block rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-5 py-2.5 text-xs font-bold text-slate-950">
                    + Post the first requirement spec
                  </ComposerModalButton>
                ) : (
                  <Link
                    href={`/signin?returnTo=${encodeURIComponent(requestedPath)}`}
                    className="inline-block rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-5 py-2.5 text-xs font-bold text-slate-950"
                  >
                    Sign In to Post Requirements
                  </Link>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="project-list space-y-3">
          {status === "all" && !query && tags.length === 0 && pagination.page === 1 && (() => {
            const shipped = rankedAll.filter((p) => p.status === "ACCEPTED" && p.acceptedSolution).slice(0, 3);
            if (shipped.length === 0) return null;
            return (
              <section
                aria-label="Recently shipped solutions"
                className="shipped-spotlight rounded-2xl border border-emerald-400/30 bg-emerald-400/5 p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    <Sparkles size={13} aria-hidden="true" />
                    Recently Shipped ({shipped.length})
                  </span>
                  <Link
                    href={buildFeedHref(basePath, { ...search, status: "accepted", page: 1 })}
                    className="text-xs font-semibold text-emerald-300 hover:underline"
                  >
                    View all accepted →
                  </Link>
                </div>
                <div className="mt-3 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  {shipped.map((item) => {
                    const builder = item.acceptedSolution?.author;
                    const builderLabel = builder?.username ? `@${builder.username}` : (builder?.name ?? "builder");
                    const metCount = item.acceptedSolution?.id ? (acceptedMetBySolution.get(item.acceptedSolution.id) ?? 0) : 0;
                    const totalReqs = item.requirements.length;
                    return (
                      <Link
                        key={item.id}
                        href={`/projects/${encodeURIComponent(item.slug)}`}
                        className="shipped-spotlight-card group flex flex-col justify-between gap-2 rounded-xl border border-emerald-400/25 bg-[#0d111a]/80 p-3 transition hover:border-emerald-400/55"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="line-clamp-2 text-xs font-bold text-slate-100 group-hover:text-sky-300">
                            {item.title}
                          </span>
                          <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-400" aria-hidden="true" />
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-1.5 font-mono text-[11px] text-slate-400">
                          <span className="inline-flex items-center gap-1.5">
                            <UserAvatar image={builder?.image ?? null} label={builderLabel} size="xs" />
                            <span>{builderLabel}</span>
                          </span>
                          {totalReqs > 0 && (
                            <span className="font-semibold text-emerald-300">
                              {metCount}/{totalReqs} met
                            </span>
                          )}
                        </div>
                      </Link>
                    );
                  })}
                </div>
              </section>
            );
          })()}

          {ranked.map((project, index) => {
            const fundedReward = hasActiveFundedBounty(project);
            const coverImage = project.images[0] ?? null;
            const sampleVisual = !coverImage ? getDemoSampleIllustration(project.slug, isSyntheticDemo) : null;
            const author = publicAuthor(project.author, now);
            const completionBadge = resolveEarnedCompletionBadge(publicAcceptedByUser.get(project.author.id) ?? 0);
            const mustCount = project.requirements.filter((r) => r.priority === "MUST_HAVE").length;
            const niceCount = project.requirements.length - mustCount;
            const relativeAge = formatRelativeTime(project.createdAt, now);
            const acceptedSol = project.status === "ACCEPTED" ? project.acceptedSolution ?? null : null;
            const acceptedMetCount = acceptedSol?.id ? (acceptedMetBySolution.get(acceptedSol.id) ?? 0) : 0;
            const acceptedBuilder = acceptedSol?.author?.username
              ? `@${acceptedSol.author.username}`
              : acceptedSol?.author?.name ?? null;
            const statusPill =
              project.status === "ACCEPTED"
                ? { label: "Accepted", tone: "status-pill-accepted" }
                : project.status === "EVALUATING"
                  ? { label: "Reviewing", tone: "status-pill-evaluating" }
                  : { label: "Open", tone: "status-pill-open" };

            return (
              <article
                key={project.id}
                data-status={project.status}
                className="project-card group flex items-start gap-4 rounded-2xl border border-slate-800 bg-[#111725] p-5 transition hover:border-slate-700"
              >
                {preview && <ProjectPrint topic={project.tags[0]} />}
                {preview && (
                  <span className="feed-rank" aria-hidden="true">
                    {String(index + 1).padStart(2, "0")}
                  </span>
                )}
                <VoteButton
                  projectTitle={project.title}
                  slug={project.slug}
                  initialCount={project.voteCount}
                  initialVoted={project.viewerHasVoted}
                  isPublic={project.visibility === "PUBLIC"}
                  isAuthenticated={Boolean(user)}
                  readOnly={!user}
                  canVote={canVoteOnProject(user, project)}
                  returnTo={requestedPath}
                />

                <div className="project-copy min-w-0 flex-1 space-y-2">
                  {/* Streamlined single top kicker: quiet author line + timestamp on left, semantic status pill on right */}
                  <div className="post-kicker flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="post-author inline-flex flex-wrap items-center gap-1.5 text-slate-400">
                      <UserAvatar
                        image={author.image}
                        label={project.author.username ?? project.author.name ?? "member"}
                        size="xs"
                      />
                      {project.author.username ? (
                        <Link
                          href={`/u/${encodeURIComponent(project.author.username)}`}
                          className="font-medium text-slate-300 hover:text-sky-300 hover:underline"
                        >
                          @{project.author.username}
                        </Link>
                      ) : (
                        <span className="font-medium text-slate-300">
                          @{project.author.name ?? "member"}
                        </span>
                      )}
                      {author.accountTier === "OFFICIAL" && (
                        <span
                          title="Official account, separate from completion history"
                          className="post-tier-tag text-[11px] font-medium text-amber-300/90"
                        >
                          · Official
                        </span>
                      )}
                      {author.proBadge && (
                          <span
                            title="Pro Supporter membership (separate from earned public completion history and vote weight)"
                            className="post-tier-tag text-[11px] font-medium text-sky-300/90"
                          >
                            · Pro Supporter
                          </span>
                        )}
                      {completionBadge.level !== "NONE" && (
                        <span
                          title={completionBadge.description}
                          className="post-earned-tag text-[11px] font-medium text-emerald-300/90"
                        >
                          · {completionBadge.shortLabel}
                        </span>
                      )}
                      {relativeAge && (
                        <time
                          dateTime={project.createdAt.toISOString()}
                          className="text-[11px] text-slate-500"
                        >
                          · {relativeAge}
                        </time>
                      )}
                    </span>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {fundedReward && project.bounty && (
                        <span
                          title={
                            isSimulatedBounty(project.bounty)
                              ? "Simulated local mock billing — no real money transferred"
                              : "Funded reward"
                          }
                          className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                            isSimulatedBounty(project.bounty)
                              ? "border border-dashed border-amber-400/60 bg-amber-400/10 text-amber-200"
                              : "border border-amber-400/40 bg-amber-400/15 text-amber-300"
                          }`}
                        >
                          {formatBountyListLabel(project.bounty)}
                        </span>
                      )}
                      <span className={`status-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${statusPill.tone}`}>
                        {project.status === "OPEN" && <span className="status-live-dot" aria-hidden="true" />}
                        {project.status === "ACCEPTED" && <CheckCircle2 size={12} aria-hidden="true" />}
                        <span>{statusPill.label}</span>
                      </span>
                    </div>
                  </div>

                  <Link
                    href={`/projects/${encodeURIComponent(project.slug)}`}
                    className="project-link block text-lg font-bold text-slate-100 hover:text-sky-300"
                  >
                    {project.title}
                  </Link>
                  <p className="line-clamp-2 text-sm text-slate-400">{project.description}</p>

                  {acceptedSol && (
                    <div className="accepted-card-banner flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs">
                      <span className="inline-flex flex-wrap items-center gap-1.5 font-medium text-emerald-200">
                        <CheckCircle2 size={14} className="shrink-0 text-emerald-400" aria-hidden="true" />
                        <span>
                          Solution accepted
                          {acceptedBuilder ? ` · Built by ${acceptedBuilder}` : ""}
                          {project.requirements.length > 0
                            ? ` · ${acceptedMetCount}/${project.requirements.length} reqs met`
                            : ""}
                        </span>
                      </span>
                      {acceptedSol.deliverableUrl && (
                        <a
                          href={acceptedSol.deliverableUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-emerald-300 hover:underline"
                        >
                          <span>Live deliverable</span>
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      )}
                    </div>
                  )}

                  {coverImage && (
                    <Link
                      href={`/projects/${encodeURIComponent(project.slug)}`}
                      className="project-media relative block overflow-hidden rounded-xl border border-slate-800 bg-[#07090e]"
                    >
                      <img
                        src={buildProjectImageUrl(project.slug, coverImage.id)}
                        alt={coverImage.altText}
                        loading="lazy"
                        className="project-media-img aspect-[16/9] max-h-72 w-full object-cover transition duration-300 group-hover:scale-[1.015]"
                      />
                      {project._count.images > 1 && (
                        <span className="media-count-badge absolute bottom-2.5 right-2.5 rounded-full bg-slate-950/80 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-100 backdrop-blur-sm">
                          +{project._count.images - 1} more
                        </span>
                      )}
                    </Link>
                  )}

                  {sampleVisual && (
                    <div className="project-media overflow-hidden rounded-xl border border-slate-800 bg-[#07090e]">
                      <Link href={`/projects/${encodeURIComponent(project.slug)}`} className="block">
                        <img
                          src={sampleVisual.src}
                          alt={sampleVisual.altText}
                          loading="lazy"
                          className="project-media-img aspect-[16/9] max-h-72 w-full object-cover transition duration-300 group-hover:scale-[1.015]"
                        />
                      </Link>
                      <div className="sample-illustration-caption px-3 py-1.5 font-mono text-[11px] text-slate-400">
                        {sampleVisual.provenanceLabel}
                      </div>
                    </div>
                  )}

                  <div className="project-meta flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-3 font-mono text-xs text-slate-500">
                      <span title={`${mustCount} must-have, ${niceCount} nice-to-have`}>
                        <ListChecks size={14} className="preview-icon" aria-hidden="true" />
                        {project.requirements.length} req{project.requirements.length === 1 ? "" : "s"}
                        {mustCount > 0 && (
                          <span className="text-slate-400"> ({mustCount} must)</span>
                        )}
                      </span>
                      <span>
                        <MessageSquare size={14} className="preview-icon" aria-hidden="true" />
                        {project._count.solutions} solution{project._count.solutions === 1 ? "" : "s"}
                      </span>
                      {project._count.images > 0 && (
                        <span>
                          {project._count.images} image{project._count.images === 1 ? "" : "s"}
                        </span>
                      )}
                      {project._count.servicePledges > 0 && (
                        <span className="text-cyan-300">
                          {project._count.servicePledges} pledge{project._count.servicePledges === 1 ? "" : "s"}
                        </span>
                      )}
                      {project._count.stars > 0 && <span>☆ {project._count.stars}</span>}
                      {project.tags.slice(0, 4).map((t) => (
                        <Link
                          key={t}
                          href={buildFeedHref(basePath, { sort, query, tags: [t] })}
                          className="feed-tag-chip rounded-full border border-sky-400/20 bg-sky-400/10 px-2 py-0.5 text-[11px] font-medium text-sky-300 hover:border-sky-400/45"
                        >
                          #{t}
                        </Link>
                      ))}
                    </div>

                    {user && (coverImage || user.id !== project.author.id) && (
                      <details className="card-overflow-menu relative">
                        <summary
                          aria-label="More post actions"
                          className="flex h-7 w-7 cursor-pointer list-none items-center justify-center rounded-lg border border-transparent text-slate-400 hover:border-slate-700 hover:text-slate-200"
                        >
                          <MoreHorizontal size={15} aria-hidden="true" />
                        </summary>
                        <div className="card-overflow-popover absolute right-0 z-20 mt-1 flex min-w-[160px] flex-col gap-1.5 rounded-xl border border-slate-700 bg-[#0d111a] p-2.5 shadow-xl">
                          {user.id !== project.author.id && (
                            <ReportButton targetType="PROJECT" targetId={project.id} />
                          )}
                          {coverImage && <ReportButton targetType="IMAGE" targetId={coverImage.id} />}
                        </div>
                      </details>
                    )}
                  </div>
                </div>
              </article>
            );
          })}

          {pagination.totalPages > 1 && (
            <nav
              aria-label="Feed pagination"
              className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] px-4 py-3 text-xs text-slate-300"
            >
              <span className="font-mono text-slate-400">
                Page {pagination.page} of {pagination.totalPages} · {pagination.totalCount} specs
              </span>
              <div className="flex items-center gap-2">
                {pagination.hasPrevPage && (
                  <Link
                    href={buildFeedHref(basePath, { ...search, page: pagination.page - 1 })}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-semibold text-slate-100 hover:border-sky-400/50"
                  >
                    ← Previous
                  </Link>
                )}
                {pagination.hasNextPage && (
                  <Link
                    href={buildFeedHref(basePath, { ...search, page: pagination.page + 1 })}
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-semibold text-slate-100 hover:border-sky-400/50"
                  >
                    Next →
                  </Link>
                )}
              </div>
            </nav>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
