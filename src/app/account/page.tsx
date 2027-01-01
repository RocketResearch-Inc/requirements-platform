import { canAccessAiPilot } from "@/lib/ai/pilot";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ProMembershipPanel } from "@/components/ProMembershipPanel";
import { ProfileSettingsPanel } from "@/components/ProfileSettingsPanel";
import { UserAvatar } from "@/components/UserAvatar";
import { getCurrentEntitlementUser, signOut } from "@/lib/auth";

export function generateMetadata(): Metadata {
  const config = getConfig();
  return {
    title: `My Account — ${config.appName}`,
    description: `Manage your profile, projects, proposed solutions, stars, and saved filters on ${config.appName}.`,
  };
}
import {
  buildProposalDeepLink,
  selectActiveSharedPrivateProjects,
  selectVisibleAccountPledges,
  selectVisibleAccountSolutions,
  selectVisibleStarredProjects,
} from "@/lib/account-summary";
import { formatBountyListLabel, isSimulatedBounty } from "@/lib/bounty-display";
import { canBuyDiscoveryCredits, loadDiscoveryTopupConfig, toPublicTopupConfig } from "@/lib/billing/topup-config";
import { resolveEarnedCompletionBadge } from "@/lib/completion-badges";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canOfferBounty, isProMemberActive } from "@/lib/entitlements";
import { buildSavedFilterHref } from "@/lib/pro-membership-service";
import { resolveEffectivePledgeStatus } from "@/lib/service-pledges-service";

const sharesPerPage = 50;

async function enrolledShares(userId: string, email: string | null, page: number) {
  if (!email) return [];
  const active = {
    revokedAt: null,
    AND: [
      { OR: [{ invitedUserId: userId }, { email: { equals: email, mode: "insensitive" as const } }] },
      { OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    ],
  };
  // Page projects before selecting a grant. Duplicate grants cannot crowd out other projects.
  const projects = await db.project.findMany({
    where: { visibility: "PRIVATE", authorId: { not: userId }, invites: { some: active } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: (page - 1) * sharesPerPage, take: sharesPerPage + 1,
    select: {
      id: true, slug: true, title: true, status: true, visibility: true, authorId: true,
      author: { select: { name: true, username: true } },
      invites: {
        where: active, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1,
        select: { id: true, email: true, invitedUserId: true, revokedAt: true, expiresAt: true },
      },
    },
  });
  return projects.flatMap(({ invites, ...project }) => invites.map(inv => ({ ...inv, project })));
}

export default async function AccountPage({ searchParams }: {
  searchParams: Promise<{
    sharedPage?: string | string[];
    checkout?: string | string[];
    topup?: string | string[];
  }>;
}) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);

  if (!user) {
    redirect("/signin?returnTo=/account");
  }

  const { sharedPage, checkout, topup } = await searchParams;
  const checkoutStatus =
    checkout === "returned" || checkout === "cancelled" ? checkout : null;
  const topupStatus =
    topup === "returned" || topup === "cancelled" ? topup : null;
  const page = config.selfEnrollBeta && typeof sharedPage === "string" && /^[1-9][0-9]{0,5}$/.test(sharedPage)
    ? Number(sharedPage) : 1;
  const normalizedEmail = user.email?.trim().toLowerCase() ?? null;

  // Run sequentially to keep connection usage strictly bounded under tight role limits.
  const myProjects = await db.project.findMany({
    where: { authorId: user.id },
    orderBy: { updatedAt: "desc" },
    include: {
      bounty: {
        select: { amountCents: true, currency: true, status: true, provider: true },
      },
      _count: {
        select: { requirements: true, solutions: true },
      },
    },
    take: 100,
  });

  const candidateInvites = config.selfEnrollBeta
    ? await enrolledShares(user.id, normalizedEmail, page)
    : await db.projectInvite.findMany({
        where: {
          revokedAt: null,
          OR: [
            { invitedUserId: user.id },
            ...(normalizedEmail ? [{ email: { equals: normalizedEmail, mode: "insensitive" as const } }] : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        include: {
          project: {
            select: {
              id: true,
              slug: true,
              title: true,
              status: true,
              visibility: true,
              authorId: true,
              author: { select: { name: true, username: true } },
            },
          },
        },
        take: 50,
      });

  const mySolutions = await db.solution.findMany({
    where: { authorId: user.id },
    orderBy: { updatedAt: "desc" },
    include: {
      project: {
        select: {
          id: true,
          authorId: true,
          slug: true,
          title: true,
          visibility: true,
          status: true,
          acceptedSolution: { select: { authorId: true } },
          invites: {
            select: {
              invitedUserId: true,
              email: true,
              token: true,
              expiresAt: true,
              revokedAt: true,
            },
          },
        },
      },
    },
    take: 50,
  });

  const myStars = await db.projectStar.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    include: {
      project: {
        select: {
          id: true,
          authorId: true,
          slug: true,
          title: true,
          visibility: true,
          status: true,
          voteCount: true,
          acceptedSolution: { select: { authorId: true } },
          invites: {
            select: {
              invitedUserId: true,
              email: true,
              token: true,
              expiresAt: true,
              revokedAt: true,
            },
          },
        },
      },
    },
    take: 50,
  });

  const myPledges = await db.servicePledge.findMany({
    where: { donorId: user.id },
    orderBy: { createdAt: "desc" },
    include: {
      project: {
        select: {
          id: true,
          authorId: true,
          slug: true,
          title: true,
          visibility: true,
          status: true,
          acceptedSolution: { select: { authorId: true } },
          invites: {
            select: {
              invitedUserId: true,
              email: true,
              token: true,
              expiresAt: true,
              revokedAt: true,
            },
          },
        },
      },
    },
    take: 50,
  });

  const publicAcceptedCount = await db.solution.count({
    where: {
      authorId: user.id,
      status: "ACCEPTED",
      project: { visibility: "PUBLIC" },
    },
  });

  const mySavedFilters = isProMemberActive(user)
    ? await db.savedFilter.findMany({
        where: { userId: user.id },
        orderBy: { createdAt: "desc" },
        take: 20,
      })
    : [];

  const pinOptions = isProMemberActive(user)
    ? await db.solution.findMany({
        where: { authorId: user.id, status: "ACCEPTED", project: { visibility: "PUBLIC", status: "ACCEPTED" } },
        select: { id: true, summary: true, project: { select: { slug: true, title: true } } },
        orderBy: { updatedAt: "desc" },
      })
    : [];

  const billingAccount = db.user
    ? await db.user.findUnique({
        where: { id: user.id },
        select: {
          stripeCustomerId: true,
          username: true,
          name: true,
          bio: true,
          image: true,
          aiDiscoveryBonusCredits: true,
        },
      })
    : null;
  const discoveryTopupConfig = toPublicTopupConfig(
    loadDiscoveryTopupConfig(process.env, { proBillingEnabled: canBuyDiscoveryCredits(config, user) }),
  );

  const moreShares = config.selfEnrollBeta && candidateInvites.length > sharesPerPage;
  const sharedPrivateInvites = selectActiveSharedPrivateProjects(
    config.restrictedBeta ? candidateInvites.slice(0, sharesPerPage).filter((invite) => Boolean(invite.email || invite.invitedUserId)) : candidateInvites, user,
  );
  const visibleSolutions = selectVisibleAccountSolutions(
    mySolutions.map((sol) => ({
      ...sol,
      project: {
        ...sol.project,
        acceptedSolutionAuthorId: sol.project.acceptedSolution?.authorId ?? null,
      },
    })),
    user,
    config,
  );
  const visibleStars = selectVisibleStarredProjects(
    myStars.map((st) => ({
      ...st,
      project: {
        ...st.project,
        acceptedSolutionAuthorId: st.project.acceptedSolution?.authorId ?? null,
      },
    })),
    user,
    config,
  );
  const visiblePledges = selectVisibleAccountPledges(
    myPledges.map((pl) => ({
      ...pl,
      status: resolveEffectivePledgeStatus(pl),
      project: {
        ...pl.project,
        acceptedSolutionAuthorId: pl.project.acceptedSolution?.authorId ?? null,
      },
    })),
    user,
    config,
  );
  const completionBadge = resolveEarnedCompletionBadge(publicAcceptedCount);
  const officialCanOfferPrice = canOfferBounty(user, config);
  const isProActive = isProMemberActive(user);
  const isHosted = config.platformMode === "hosted";
  const pinnablePublicAcceptedSolutions = pinOptions
    .map((sol) => ({
      id: sol.id,
      projectSlug: sol.project.slug,
      projectTitle: sol.project.title,
      summary: sol.summary,
    }));

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <section className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-slate-800 bg-[#111725] p-6">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-sky-300">
              {user.accountTier === "OFFICIAL"
                ? "OFFICIAL ACCOUNT"
                : user.accountTier === "PRO"
                  ? "PRO SUPPORTER"
                  : "FREE ACCOUNT"}
            </span>
            {completionBadge.level !== "NONE" && (
              <span
                title={completionBadge.description}
                className="rounded-full border border-emerald-400/40 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-xs font-semibold text-emerald-300"
              >
                {completionBadge.label}
              </span>
            )}
            {!isHosted && (
              <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-xs text-slate-300">
                SELF-HOSTED · BILLING DISABLED
              </span>
            )}
            {isHosted && config.billingProvider === "mock" && (
              <span className="rounded-full border border-dashed border-amber-400/60 bg-amber-400/10 px-2.5 py-0.5 font-mono text-xs text-amber-200">
                LOCAL MOCK BILLING
              </span>
            )}
          </div>

          <div className="flex items-center gap-3 pt-1">
            <UserAvatar
              image={billingAccount?.image ?? user.image ?? null}
              label={billingAccount?.username ?? billingAccount?.name ?? user.email}
              size="lg"
            />
            <div>
              <h1 className="text-2xl font-extrabold tracking-tight text-slate-100">
                My Projects &amp; Solutions
              </h1>
              <p className="font-mono text-xs text-slate-400">
                {billingAccount?.username ? `@${billingAccount.username} · ` : ""}
                {user.email}
              </p>
            </div>
          </div>
          <p className="max-w-2xl text-xs leading-relaxed text-slate-400">
            Every account holder can create both public and private projects, vote on public projects, and propose
            solutions.
            {officialCanOfferPrice && config.billingProvider === "mock"
              ? " Local mock billing is active — no real payments or payouts are transferred."
              : " Service pledges and any project sponsorships are coordinated directly off-platform."}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {billingAccount?.username && (
            <Link
              href={`/u/${encodeURIComponent(billingAccount.username)}`}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
            >
              Public Profile
            </Link>
          )}
          <Link
            href="/projects/new"
            className="rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-xs font-bold text-slate-950"
          >
            + Post Requirements
          </Link>
          <form
            action={async () => {
              "use server";
              await signOut({ redirectTo: "/" });
            }}
          >
            <button
              type="submit"
              className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:border-rose-400/50 hover:text-rose-200"
            >
              Sign out
            </button>
          </form>
        </div>
      </section>

      <ProfileSettingsPanel
        initialUsername={billingAccount?.username ?? null}
        initialName={billingAccount?.name ?? null}
        initialBio={billingAccount?.bio ?? null}
        initialImage={billingAccount?.image ?? user.image ?? null}
        aiPixelArtEnabled={canAccessAiPilot(user) && config.aiAvatarEnabled}
        fixedAvatarThemes={canAccessAiPilot(user) && config.aiFixedAvatarThemes}
        contextPolicy={config.aiAvatarContextPolicy}
        isProActive={isProActive}
        aiRequirePro={config.aiRequirePro}
        aiPixelArtMonthlyLimit={config.aiPixelArtMonthlyLimit}
      />

      <ProMembershipPanel
        key={user.id}
        isProActive={isProActive}
        accountTier={user.accountTier}
        showProBadge={user.showProBadge !== false}
        pinnedSolutionId={user.pinnedSolutionId ?? null}
        initialFilters={mySavedFilters.map((sf) => ({
          id: sf.id,
          name: sf.name,
          query: sf.query,
          tags: sf.tags,
          sort: sf.sort,
          href: buildSavedFilterHref(sf),
        }))}
        pinnableSolutions={pinnablePublicAcceptedSolutions}
        rewardsEnabled={isHosted && config.billingProvider === "mock"}
        proBillingEnabled={config.proBillingEnabled}
        proAnnualPriceLabel={config.proAnnualPriceLabel}
        hasStripeCustomer={Boolean(billingAccount?.stripeCustomerId)}
        checkoutStatus={checkoutStatus}
        topupStatus={topupStatus}
        discoveryBonusCredits={billingAccount?.aiDiscoveryBonusCredits ?? 0}
        discoveryTopupConfig={discoveryTopupConfig}
        aiSpecAssistEnabled={canAccessAiPilot(user) && config.aiRequirePro && config.aiSpecAssistEnabled}
        aiPixelArtEnabled={canAccessAiPilot(user) && config.aiRequirePro && config.aiPixelArtEnabled}
        aiSpecMonthlyLimit={config.aiSpecMonthlyLimit}
        aiPixelArtMonthlyLimit={config.aiPixelArtMonthlyLimit}
      />

      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            My Projects — Public &amp; Private ({myProjects.length})
          </h2>
        </div>

        {myProjects.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-[#111725] p-6 text-sm text-slate-400">
            You have not posted any requirements yet.{" "}
            <Link href="/projects/new" className="text-sky-300 underline hover:text-sky-200">
              Add your first project →
            </Link>
          </div>
        ) : (
          <div className="space-y-3">
            {myProjects.map((project) => {
              const showBounty =
                project.bounty &&
                (project.bounty.status === "FUNDED" || project.bounty.status === "RELEASED");
              return (
                <article
                  key={project.id}
                  className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-[#111725] p-5"
                >
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                          project.visibility === "PRIVATE"
                            ? "border border-slate-700 bg-slate-900 text-slate-300"
                            : "border border-sky-400/30 bg-sky-400/10 text-sky-300"
                        }`}
                      >
                        {project.visibility === "PRIVATE" ? "PRIVATE · INVITE-ONLY" : "PUBLIC"}
                      </span>
                      <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                        {project.status}
                      </span>
                      {showBounty && project.bounty && (
                        <span
                          className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                            isSimulatedBounty(project.bounty)
                              ? "border border-dashed border-amber-400/60 bg-amber-400/10 text-amber-200"
                              : "border border-amber-400/40 bg-amber-400/15 text-amber-300"
                          }`}
                        >
                          {formatBountyListLabel(project.bounty)}
                        </span>
                      )}
                    </div>
                    <Link
                      href={`/projects/${encodeURIComponent(project.slug)}`}
                      className="block text-base font-bold text-slate-100 hover:text-sky-300"
                    >
                      {project.title}
                    </Link>
                    <div className="flex flex-wrap gap-3 font-mono text-xs text-slate-500">
                      <span>
                        {project._count.requirements}{" "}
                        {project._count.requirements === 1 ? "requirement" : "requirements"}
                      </span>
                      <span>
                        {project._count.solutions} proposed{" "}
                        {project._count.solutions === 1 ? "solution" : "solutions"}
                      </span>
                      {project.visibility === "PUBLIC" && (
                        <span>
                          {project.voteCount} {project.voteCount === 1 ? "vote" : "votes"}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    <Link
                      href={`/projects/${encodeURIComponent(project.slug)}`}
                      className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
                    >
                      Open
                    </Link>
                    {project.status !== "ACCEPTED" && project.status !== "CANCELLED" && (
                      <Link
                        href={`/projects/${encodeURIComponent(project.slug)}/edit`}
                        className="rounded-lg border border-slate-800 bg-[#0d111a] px-3 py-1.5 text-xs font-semibold text-slate-300 hover:border-sky-400/40"
                      >
                        Edit
                      </Link>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {(sharedPrivateInvites.length > 0 || page > 1 || moreShares) && (
        <section id="shared" className="space-y-3">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            Private Projects Shared With Me ({sharedPrivateInvites.length} on this page)
          </h2>
          <div className="space-y-2.5">
            {sharedPrivateInvites.map((inv) => (
              <article
                key={inv.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      PRIVATE · INVITED
                    </span>
                    <span className="font-mono text-xs text-slate-500">
                      by @{inv.project.author.username ?? inv.project.author.name ?? "member"}
                    </span>
                  </div>
                  <Link
                    href={`/projects/${encodeURIComponent(inv.project.slug)}`}
                    className="block text-sm font-bold text-slate-100 hover:text-sky-300"
                  >
                    {inv.project.title}
                  </Link>
                </div>
                <Link
                  href={`/projects/${encodeURIComponent(inv.project.slug)}`}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
                >
                  Open Project →
                </Link>
              </article>
            ))}
          </div>
          {page > 1 && <Link className="mr-4 underline" href={`/account?sharedPage=${page - 1}#shared`}>Previous projects</Link>}
          {moreShares && <Link className="underline" href={`/account?sharedPage=${page + 1}#shared`}>More projects</Link>}
        </section>
      )}

      <section className="space-y-3">
        <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
          My Proposed Solutions ({visibleSolutions.length})
        </h2>

        {visibleSolutions.length === 0 ? (
          <div className="rounded-2xl border border-slate-800 bg-[#111725] p-6 text-sm text-slate-400">
            You have not proposed any solutions yet.{" "}
            <Link href="/explore" className="text-sky-300 underline hover:text-sky-200">
              Explore public requirements →
            </Link>
          </div>
        ) : (
          <div className="space-y-2.5">
            {visibleSolutions.map((sol) => (
              <article
                key={sol.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-4"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-200">
                      {sol.status}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {sol.project.visibility} · {sol.project.status}
                    </span>
                  </div>
                  <Link
                    href={`/projects/${encodeURIComponent(sol.project.slug)}`}
                    className="block text-sm font-bold text-slate-100 hover:text-sky-300"
                  >
                    {sol.project.title}
                  </Link>
                  <p className="line-clamp-2 text-xs text-slate-400">{sol.summary}</p>
                </div>
                <Link
                  href={buildProposalDeepLink(sol.project.slug, sol.id)}
                  aria-label={`View your proposal on ${sol.project.title}`}
                  className="shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
                >
                  View Proposal →
                </Link>
              </article>
            ))}
          </div>
        )}
      </section>

      {visibleStars.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            Starred Requirements ({visibleStars.length})
          </h2>
          <div className="space-y-2.5">
            {visibleStars.map((st) => (
              <article
                key={st.projectId}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-amber-300">★</span>
                    <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[11px] text-slate-300">
                      {st.project.visibility} · {st.project.status}
                    </span>
                  </div>
                  <Link
                    href={`/projects/${encodeURIComponent(st.project.slug)}`}
                    className="block text-sm font-bold text-slate-100 hover:text-sky-300"
                  >
                    {st.project.title}
                  </Link>
                </div>
                <Link
                  href={`/projects/${encodeURIComponent(st.project.slug)}`}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
                >
                  Open →
                </Link>
              </article>
            ))}
          </div>
        </section>
      )}

      {visiblePledges.length > 0 && (
        <section className="space-y-3">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            My Zero-Custody Service Pledges ({visiblePledges.length})
          </h2>
          <div className="space-y-2.5">
            {visiblePledges.map((pl) => (
              <article
                key={pl.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[#111725] p-4"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full border border-cyan-400/40 bg-cyan-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                      {pl.status}
                    </span>
                    <span className="text-xs font-semibold text-slate-200">{pl.serviceName}</span>
                    <span className="font-mono text-[11px] text-slate-400">· {pl.quotaLabel}</span>
                  </div>
                  <Link
                    href={`/projects/${encodeURIComponent(pl.project.slug)}#service-pledges`}
                    className="block text-sm font-bold text-slate-100 hover:text-sky-300"
                  >
                    {pl.project.title}
                  </Link>
                </div>
                <Link
                  href={`/projects/${encodeURIComponent(pl.project.slug)}#service-pledges`}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
                >
                  Manage Pledge →
                </Link>
              </article>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
