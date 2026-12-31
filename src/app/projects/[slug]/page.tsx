import type { Metadata } from "next";
import { CheckCircle2, GitFork, Sparkles } from "lucide-react";
import { parseAcceptanceChecks } from "@/lib/acceptance-harness";
import { displayAuthorSelect, publicAuthor, publicPin } from "@/lib/member-display";
import { ProjectPrint } from "@/components/ProjectPrint";
import { RichText } from "@/components/RichText";
import { previewEnabled } from "@/lib/design-preview";
import { buildProposalAnchorId } from "@/lib/account-summary";
import { formatRelativeTime } from "@/lib/time-format";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { projectSocialImageUrl } from "@/lib/feed-selection";
import { getConfig } from "@/lib/config";
import { canAccessAiPilot } from "@/lib/ai/pilot";
import { buildPublicProjectJsonLd, serializeJsonLd } from "@/lib/json-ld";
import { canBrowsePublic, isEmailAllowedForInstance, isProMemberActive } from "@/lib/entitlements";
import { db } from "@/lib/db";
import { formatBountyDetailLabel, isSimulatedBounty } from "@/lib/bounty-display";
import { resolveEarnedCompletionBadge } from "@/lib/completion-badges";
import { buildProjectImageUrl, getDemoSampleIllustration } from "@/lib/images-service";
import { buildInviteSharePath } from "@/lib/invites-service";
import { resolveProjectDetailAccess } from "@/lib/projects-service";
import { resolveEffectivePledgeStatus } from "@/lib/service-pledges-service";
import { filterVisibleSolutionsForViewer } from "@/lib/solutions-service";
import { AcceptanceHarnessPanel } from "@/components/AcceptanceHarnessPanel";
import { BuildingNowPanel } from "@/components/BuildingNowPanel";
import { ProjectAlternativesPanel } from "@/components/ProjectAlternativesPanel";
import { PrivateInviteManager } from "@/components/PrivateInviteManager";
import { CopySpecButton } from "@/components/CopySpecButton";
import { ProjectDiscussionPanel } from "@/components/ProjectDiscussionPanel";
import { ProjectImagesManager } from "@/components/ProjectImagesManager";
import { buildPortableSpecDocument, formatProjectSpecMarkdown } from "@/lib/spec-markdown";
import { serializeProjectAlternative } from "@/lib/project-alternatives-service";
import { buildReadmeBadgeMarkdown, resolveProjectBadgeContent } from "@/lib/readme-badge";
import { ReportButton } from "@/components/ReportButton";
import { ServicePledgesPanel } from "@/components/ServicePledgesPanel";
import { SolutionProposalForm } from "@/components/SolutionProposalForm";
import { SolutionsPanel } from "@/components/SolutionsPanel";
import { StarButton } from "@/components/StarButton";
import { UserAvatar } from "@/components/UserAvatar";
import { VoteButton } from "@/components/VoteButton";

interface ProjectDetailPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ invite?: string | string[] }>;
}

export async function generateMetadata({ params, searchParams }: ProjectDetailPageProps): Promise<Metadata> {
  const { slug } = await params;
  const { invite } = await searchParams;
  const inviteToken = typeof invite === "string" ? invite : undefined;
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(user, config)) {
    return { title: `Project — ${config.appName}` };
  }

  const project = await db.project
    .findUnique({
      where: { slug },
      select: {
        id: true,
        slug: true,
        authorId: true,
        title: true,
        description: true,
        deliverable: true,
        tags: true,
        visibility: true,
        status: true,
        voteCount: true,
        requirements: { select: { order: true, title: true, details: true, priority: true } },
        acceptedSolution: { select: { authorId: true } },
        invites: {
          select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
        },
      },
    })
    .catch(() => null);

  const outcome = resolveProjectDetailAccess({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    return { title: `Project — ${config.appName}` };
  }

  const summary = outcome.project.description.replace(/\s+/g, " ").trim().slice(0, 160);
  const title = `${outcome.project.title} — ${config.appName}`;
  const isIndexablePublic = outcome.project.visibility === "PUBLIC" && outcome.project.status !== "DRAFT";
  const canonicalPath = `/projects/${encodeURIComponent(outcome.project.slug)}`;
  const appOrigin = config.appUrl.replace(/\/+$/, "");
  const socialImageUrl = projectSocialImageUrl(appOrigin, outcome.project);
  const socialImageAlt = outcome.project.status === "CANCELLED" ? config.appName : title;
  return {
    title,
    description: summary,
    ...(isIndexablePublic
      ? {
          alternates: { canonical: canonicalPath },
          openGraph: {
            type: "article",
            title,
            description: summary,
            url: canonicalPath,
            ...(socialImageUrl
              ? {
                  images: [
                    {
                      url: socialImageUrl,
                      alt: socialImageAlt,
                      width: 1200,
                      height: 630,
                    },
                  ],
                }
              : { images: [{ url: new URL("/og-card.png", config.appUrl).toString(), alt: config.appName }] }),
          },
          ...(socialImageUrl
            ? {
                twitter: {
                  card: "summary_large_image" as const,
                  title,
                  description: summary,
                  images: [socialImageUrl],
                },
              }
            : {}),
        }
      : { robots: { index: false, follow: false } }),
  };
}

export default async function ProjectDetailPage({ params, searchParams }: ProjectDetailPageProps) {
  const { slug } = await params;
  const { invite } = await searchParams;
  const inviteToken = typeof invite === "string" ? invite : undefined;
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const signInPath = `/signin?returnTo=${encodeURIComponent(`/projects/${encodeURIComponent(slug)}`)}`;
  if (!canBrowsePublic(user, config)) redirect(signInPath);

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      author: {
        select: { ...displayAuthorSelect, pinnedSolutionId: true },
      },
      requirements: {
        orderBy: { order: "asc" },
      },
      bounty: {
        select: { amountCents: true, currency: true, status: true, provider: true },
      },
      invites: {
        orderBy: { createdAt: "desc" },
      },
      acceptedSolution: {
        select: { authorId: true },
      },
      solutions: {
        orderBy: { createdAt: "desc" },
        include: {
          author: { select: { ...displayAuthorSelect, pinnedSolutionId: true } },
          responses: true,
          comments: {
            orderBy: { createdAt: "asc" },
            include: { author: { select: { name: true, username: true } } },
          },
        },
      },
      servicePledges: {
        orderBy: { createdAt: "desc" },
        include: {
          donor: { select: { id: true, name: true, username: true } },
        },
      },
      images: {
        where: { hiddenAt: null },
        orderBy: { order: "asc" },
        select: { id: true, altText: true, mimeType: true, byteSize: true },
      },
      projectComments: {
        where: { hiddenAt: null },
        orderBy: { createdAt: "asc" },
        take: 100,
        include: {
          author: { select: displayAuthorSelect },
        },
      },
      builderClaims: {
        orderBy: { updatedAt: "desc" },
        take: 25,
        include: {
          user: { select: displayAuthorSelect },
        },
      },
      alternatives: {
        orderBy: { updatedAt: "desc" },
        take: 12,
        include: {
          author: { select: { username: true, name: true } },
        },
      },
      votes: user
        ? {
            where: { userId: user.id },
            select: { userId: true },
          }
        : false,
      stars: user
        ? {
            where: { userId: user.id },
            select: { userId: true },
          }
        : false,
      _count: {
        select: { solutions: true, stars: true },
      },
    },
  });

  const outcome = resolveProjectDetailAccess({
    user,
    project: project
      ? {
          ...project,
          acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
        }
      : null,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    if (outcome.statusCode === 401 || (!user && inviteToken && config.enabledSsoProviders.length)) {
      // Give any unauthenticated token URL the same sign-in path. The verified
      // account is checked on return. Never echo the private URL into OAuth.
      redirect(signInPath);
    }
    notFound();
  }

  const record = outcome.project;
  const visibleInvites = project?.invites.filter(inv => !config.selfEnrollBeta || inv.createdById === user?.id) ?? [];
  const viewerHasVoted = Boolean(project && Array.isArray(project.votes) && project.votes.length > 0);
  const viewerHasStarred = Boolean(project && Array.isArray(project.stars) && project.stars.length > 0);
  const showFundedBounty =
    record.bounty && (record.bounty.status === "FUNDED" || record.bounty.status === "RELEASED");
  const isRequester = Boolean(user && user.id === record.authorId);
  const viewerLatestSolutionStatus =
    user && project
      ? (project.solutions.find((s) => s.authorId === user.id)?.status ?? null)
      : null;

  const filteredSolutions = project ? filterVisibleSolutionsForViewer(project.solutions, user, record) : [];
  const participantIds = [
    ...new Set([record.authorId, ...filteredSolutions.map((s) => s.authorId)]),
  ];
  // Strictly PUBLIC requester-accepted counts only — never leaks private project activity!
  const publicAcceptedRows =
    participantIds.length > 0
      ? await db.solution
          .groupBy({
            by: ["authorId"],
            where: {
              authorId: { in: participantIds },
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
  const authorCompletionBadge = resolveEarnedCompletionBadge(
    publicAcceptedByUser.get(record.authorId) ?? 0,
  );

  // Only link to a participant’s current, public, accepted work. This page
  // has already checked access and filtered proposals for the viewer.
  const pinIds = [record.author, ...filteredSolutions.map((s) => s.author)]
    .flatMap((author) => author.pinnedSolutionId ? [author.pinnedSolutionId] : []);
  const pins = pinIds.length ? await db.solution.findMany({
    where: {
      id: { in: pinIds }, authorId: { in: participantIds }, status: "ACCEPTED",
      project: { visibility: "PUBLIC", status: "ACCEPTED" },
    },
    select: {
      id: true, authorId: true, status: true, summary: true,
      project: { select: { visibility: true, slug: true, title: true } },
    },
  }) : [];
  const pinsById = new Map(pins.map((pin) => [pin.id, pin]));
  const now = new Date();
  const author = publicAuthor(record.author, now);
  const authorPin = publicPin(record.author, pinsById.get(record.author.pinnedSolutionId ?? ""), now);

  const requirementTitleMap = new Map(record.requirements.map((r) => [r.id, r.title]));
  const visibleSolutions = filteredSolutions.map((sol) => ({
    id: sol.id,
    authorId: sol.authorId,
    authorLabel: sol.author.username ?? sol.author.name ?? "member",
    authorImage: sol.author.image ?? null,
    authorAccountTier: publicAuthor(sol.author, now).accountTier,
    proBadge: publicAuthor(sol.author, now).proBadge,
    pinnedWork: publicPin(sol.author, pinsById.get(sol.author.pinnedSolutionId ?? ""), now),
    authorPublicAcceptedCount: publicAcceptedByUser.get(sol.authorId) ?? 0,
    summary: sol.summary,
    approach: sol.approach,
    deliverableUrl: sol.deliverableUrl,
    repositoryUrl: sol.repositoryUrl,
    deliverableNotes: sol.deliverableNotes,
    status: sol.status,
    createdAt: sol.createdAt.toISOString(),
    responses: sol.responses.map((r) => ({
      requirementItemId: r.requirementItemId,
      requirementTitle: requirementTitleMap.get(r.requirementItemId) ?? "Requirement",
      status: r.status,
      notes: r.notes,
    })),
    comments: sol.comments.map((c) => ({
      id: c.id,
      authorLabel: c.author.username ?? c.author.name ?? "member",
      body: c.body,
      createdAt: c.createdAt.toISOString(),
    })),
  }));

  const visiblePledges = project
    ? project.servicePledges.map((p) => ({
        id: p.id,
        donorId: p.donorId,
        donorLabel: p.donor.username ?? p.donor.name ?? "member",
        serviceName: p.serviceName,
        scopeSummary: p.scopeSummary,
        quotaLabel: p.quotaLabel,
        delegationNotes: p.delegationNotes,
        status: resolveEffectivePledgeStatus(p),
        expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
        createdAt: p.createdAt.toISOString(),
      }))
    : [];

  const visibleImages = project
    ? project.images.map((img) => ({
        id: img.id,
        url: buildProjectImageUrl(record.slug, img.id, inviteToken),
        altText: img.altText,
        mimeType: img.mimeType,
        byteSize: img.byteSize,
      }))
    : [];

  const visibleProjectComments = project
    ? (project.projectComments ?? []).map((c) => {
        const display = publicAuthor(c.author, now);
        return {
          id: c.id,
          authorId: c.authorId,
          authorLabel: c.author.username ?? c.author.name ?? "member",
          authorUsername: c.author.username ?? null,
          authorImage: display.image,
          authorAccountTier: display.accountTier,
          proBadge: display.proBadge,
          isRequester: c.authorId === record.authorId,
          body: c.body,
          createdAt: c.createdAt.toISOString(),
        };
      })
    : [];

  const visibleBuilderClaims = project
    ? (project.builderClaims ?? []).map((c) => {
        const display = publicAuthor(c.user, now);
        return {
          userId: c.userId,
          authorLabel: c.user.username ?? c.user.name ?? "member",
          authorUsername: c.user.username ?? null,
          authorImage: display.image,
          note: c.note,
          updatedAt: c.updatedAt.toISOString(),
        };
      })
    : [];

  const parsedAcceptanceChecks = parseAcceptanceChecks(project?.acceptanceChecks);
  const remixHref = inviteToken
    ? `/projects/new?remix=${encodeURIComponent(record.slug)}&invite=${encodeURIComponent(inviteToken)}`
    : `/projects/new?remix=${encodeURIComponent(record.slug)}`;

  const readOnly = config.allowReadOnlyPreview && !config.enabledSsoProviders.length;
  const preview = previewEnabled(config.appUrl);
  const isSyntheticDemo =
    config.authDevLogin || (config.platformMode === "hosted" && config.billingProvider === "mock");
  const sampleVisual = getDemoSampleIllustration(record.slug, isSyntheticDemo);
  const mustHaveCount = record.requirements.filter((r) => r.priority === "MUST_HAVE").length;
  const niceToHaveCount = record.requirements.length - mustHaveCount;
  const acceptedSolution = visibleSolutions.find((s) => s.status === "ACCEPTED") ?? null;
  const acceptedCoverageByReq = new Map(
    (acceptedSolution?.responses ?? []).map((r) => [r.requirementItemId, r]),
  );
  const acceptedAnchor = acceptedSolution ? `#${buildProposalAnchorId(acceptedSolution.id)}` : null;
  const acceptedMustIds = new Set(record.requirements.filter((r) => r.priority === "MUST_HAVE").map((r) => r.id));
  const acceptedReadmeBadgeMarkdown =
    record.visibility === "PUBLIC" && record.status === "ACCEPTED" && acceptedSolution
      ? buildReadmeBadgeMarkdown({
          appUrl: config.appUrl,
          appName: config.appName,
          slug: record.slug,
          proposalAnchorId: buildProposalAnchorId(acceptedSolution.id),
          label: `${config.appName} · ${
            resolveProjectBadgeContent({
              appName: config.appName,
              status: record.status,
              requirementCount: record.requirements.length,
              mustHaveCount: acceptedMustIds.size,
              acceptedMetMustCount: acceptedSolution.responses.filter(
                (r) => r.status === "MET" && acceptedMustIds.has(r.requirementItemId),
              ).length,
              acceptedMetTotalCount: acceptedSolution.responses.filter((r) => r.status === "MET").length,
            }).rightText
          }`,
        })
      : null;
  const publishedAgo = project?.createdAt ? formatRelativeTime(project.createdAt, now) : "";
  const showAiPixelArt =
    config.aiPixelArtEnabled &&
    canAccessAiPilot(user) &&
    (!config.aiRequirePro || isProMemberActive(user) || config.proBillingEnabled || config.billingProvider === "mock");
  const showAiDiscovery =
    record.status !== "DRAFT" && record.status !== "CANCELLED" && Boolean(user) &&
    config.aiDiscoveryEnabled &&
    canAccessAiPilot(user) &&
    (!config.aiRequirePro || isProMemberActive(user) || config.proBillingEnabled || config.billingProvider === "mock");
  const visibleAlternatives = (project?.alternatives ?? []).map((alt) =>
    serializeProjectAlternative(alt),
  );
  const appOrigin = config.appUrl.replace(/\/+$/, "");
  const publicSocialImageUrl = projectSocialImageUrl(appOrigin, record);
  const acceptedSolutionAuthor = acceptedSolution
    ? filteredSolutions.find((s) => s.id === acceptedSolution.id)?.author
    : null;
  const jsonLd = buildPublicProjectJsonLd({
    appUrl: config.appUrl,
    appName: config.appName,
    slug: record.slug,
    title: record.title,
    description: record.description,
    visibility: record.visibility,
    status: record.status,
    tags: record.tags,
    voteCount: record.voteCount,
    requirementCount: record.requirements.length,
    createdAt: project?.createdAt,
    updatedAt: project?.updatedAt,
    authorName: record.author.name ?? record.author.username ?? "member",
    authorUsername: record.author.username,
    imageUrl: publicSocialImageUrl,
    acceptedSolution: acceptedSolution
      ? {
          authorName: acceptedSolutionAuthor?.name ?? acceptedSolution.authorLabel,
          authorUsername: acceptedSolutionAuthor?.username ?? null,
          repositoryUrl: acceptedSolution.repositoryUrl,
          deliverableUrl: acceptedSolution.deliverableUrl,
        }
      : null,
  });
  const statusPill =
    record.status === "ACCEPTED"
      ? { label: "Accepted", tone: "status-pill-accepted" }
      : record.status === "EVALUATING"
        ? { label: "Reviewing", tone: "status-pill-evaluating" }
        : { label: "Open for Proposals", tone: "status-pill-open" };

  return (
    <div className="project-detail mx-auto max-w-4xl space-y-6">
      {jsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: serializeJsonLd(jsonLd) }}
        />
      )}
      <nav aria-label="Breadcrumb" className="detail-crumb">
        <Link href="/explore">← Back to Explore</Link>
        <span aria-hidden="true">/</span>
        {record.tags[0] ? (
          <Link href={`/explore?tag=${encodeURIComponent(record.tags[0])}`}>#{record.tags[0]}</Link>
        ) : (
          <span>{record.visibility === "PRIVATE" ? "Private Spec" : "Public Spec"}</span>
        )}
        <span aria-hidden="true">/</span>
        <span className="detail-crumb-current">{record.status}</span>
      </nav>
      <div
        data-status={record.status}
        className="project-overview project-hero-card flex items-start justify-between gap-4 rounded-2xl border border-slate-800 bg-[#111725] p-6"
      >
        {preview && <ProjectPrint topic={record.tags[0]} />}
        <div className="overview-copy flex flex-col items-start gap-4 sm:flex-row">
          <VoteButton
            projectTitle={record.title}
            slug={record.slug}
            initialCount={record.voteCount}
            initialVoted={viewerHasVoted}
            isPublic={record.visibility === "PUBLIC"}
            isAuthenticated={Boolean(user)}
            canVote={outcome.permissions.canVote}
            readOnly={readOnly}
            returnTo={`/projects/${record.slug}`}
          />

          <div className="min-w-0 flex-1 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`status-pill inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${statusPill.tone}`}>
                {record.status === "OPEN" && <span className="status-live-dot" aria-hidden="true" />}
                {record.status === "ACCEPTED" && <CheckCircle2 size={12} aria-hidden="true" />}
                <span>{statusPill.label}</span>
              </span>
              {record.visibility === "PRIVATE" && (
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-300">
                  PRIVATE · INVITE-ONLY
                </span>
              )}
              {showFundedBounty && record.bounty && (
                <span
                  title={
                    isSimulatedBounty(record.bounty)
                      ? "Simulated local mock billing — no real money transferred"
                      : "Funded reward"
                  }
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold ${
                    isSimulatedBounty(record.bounty)
                      ? "border border-dashed border-amber-400/60 bg-amber-400/10 text-amber-200"
                      : "border border-amber-400/40 bg-amber-400/15 text-amber-300"
                  }`}
                >
                  {formatBountyDetailLabel(record.bounty)}
                </span>
              )}
              {publishedAgo && (
                <span className="font-mono text-[11px] text-slate-400">
                  Posted {publishedAgo}
                </span>
              )}
            </div>

            <h1 className="text-2xl font-extrabold tracking-tight text-slate-100">{record.title}</h1>
            <RichText text={record.description} />

            <dl className="spec-snapshot-strip grid grid-cols-2 gap-2 pt-1 sm:grid-cols-4">
              <div className="spec-snapshot-tile rounded-xl border border-slate-800/80 bg-[#0d111a] px-3 py-2">
                <dt className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Must-Have
                </dt>
                <dd className="mt-0.5 text-sm font-bold text-slate-100">
                  {mustHaveCount} <span className="text-xs font-normal text-slate-400">/ {record.requirements.length}</span>
                </dd>
              </div>
              <div className="spec-snapshot-tile rounded-xl border border-slate-800/80 bg-[#0d111a] px-3 py-2">
                <dt className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Nice-to-Have
                </dt>
                <dd className="mt-0.5 text-sm font-bold text-slate-100">{niceToHaveCount}</dd>
              </div>
              <div className="spec-snapshot-tile rounded-xl border border-slate-800/80 bg-[#0d111a] px-3 py-2">
                <dt className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Solutions
                </dt>
                <dd className="mt-0.5 text-sm font-bold text-slate-100">{record._count.solutions}</dd>
              </div>
              <div className="spec-snapshot-tile rounded-xl border border-slate-800/80 bg-[#0d111a] px-3 py-2">
                <dt className="font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {acceptedSolution ? "Verified Coverage" : "Watchlist Stars"}
                </dt>
                <dd className="mt-0.5 text-sm font-bold text-slate-100">
                  {acceptedSolution ? (
                    <a href={acceptedAnchor ?? "#proposed-solutions"} className="text-emerald-300 hover:underline">
                      {acceptedSolution.responses.filter((r) => r.status === "MET").length}/{record.requirements.length} met
                    </a>
                  ) : (
                    record._count.stars
                  )}
                </dd>
              </div>
            </dl>

            <div className="project-meta flex flex-wrap items-center gap-3 pt-1 font-mono text-xs text-slate-500">
              <span className="inline-flex flex-wrap items-center gap-1.5">
                <UserAvatar
                  image={author.image}
                  label={record.author.username ?? record.author.name ?? "member"}
                  size="xs"
                />
                {record.author.username ? (
                  <span>
                    Posted by{" "}
                    <Link
                      href={`/u/${encodeURIComponent(record.author.username)}`}
                      className="text-slate-300 hover:text-sky-300 hover:underline"
                    >
                      @{record.author.username}
                    </Link>
                  </span>
                ) : (
                  <span>Posted by @{record.author.name ?? "member"}</span>
                )}
                {author.accountTier === "OFFICIAL" && (
                  <span
                    title="Official account, separate from earned completion history"
                    className="rounded border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 text-[10px] text-amber-300"
                  >
                    Official
                  </span>
                )}
                {author.proBadge && <span className="text-xs text-sky-300">Pro Supporter</span>}
                {authorPin && <Link className="text-xs underline" href={authorPin.href}>Pinned work · {authorPin.title}</Link>}
                {authorCompletionBadge.level !== "NONE" && (
                  <span
                    title={authorCompletionBadge.description}
                    className="rounded border border-emerald-400/35 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] text-emerald-300"
                  >
                    {authorCompletionBadge.shortLabel}
                  </span>
                )}
              </span>
              <span>
                {record._count.solutions} proposed {record._count.solutions === 1 ? "solution" : "solutions"}
              </span>
              {record.tags.map((t) => (
                <Link
                  key={t}
                  href={`/explore?tag=${encodeURIComponent(t)}`}
                  className="rounded border border-slate-800 bg-[#0d111a] px-1.5 py-0.5 text-[11px] text-slate-400 hover:text-sky-300"
                >
                  #{t}
                </Link>
              ))}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <CopySpecButton
            filenameSlug={record.slug}
            isPublic={record.visibility === "PUBLIC"}
            alignmentTool={config.specAlignmentTool}
            specJson={JSON.stringify(
              buildPortableSpecDocument({
                appName: config.appName,
                slug: record.slug,
                title: record.title,
                description: record.description,
                deliverable: record.deliverable,
                acceptanceChecks: project?.acceptanceChecks ?? null,
                status: record.status,
                visibility: record.visibility,
                tags: record.tags,
                requirements: record.requirements,
                projectUrl:
                  record.visibility === "PUBLIC"
                    ? `${appOrigin}/projects/${encodeURIComponent(record.slug)}`
                    : null,
              }),
              null,
              2,
            )}
            markdown={formatProjectSpecMarkdown({
              appName: config.appName,
              slug: record.slug,
              title: record.title,
              description: record.description,
              deliverable: record.deliverable,
              acceptanceChecks: project?.acceptanceChecks ?? null,
              status: record.status,
              visibility: record.visibility,
              tags: record.tags,
              requirements: record.requirements,
              projectUrl:
                record.visibility === "PUBLIC"
                  ? `${appOrigin}/projects/${encodeURIComponent(record.slug)}`
                  : null,
              specJsonUrl:
                record.visibility === "PUBLIC"
                  ? `${appOrigin}/api/projects/${encodeURIComponent(record.slug)}/spec`
                  : null,
            })}
          />
          {!readOnly && (
            <Link
              href={remixHref}
              title="Fork / Remix this spec into a new editable requirements draft"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-sky-400/50 hover:text-sky-200"
            >
              <GitFork size={13} aria-hidden="true" />
              <span>Remix Spec</span>
            </Link>
          )}
          {!readOnly && <StarButton
            slug={record.slug}
            inviteToken={inviteToken}
            initialStarred={viewerHasStarred}
            initialCount={record._count.stars}
            isAuthenticated={Boolean(user)}
            returnTo={
              inviteToken
                ? `/projects/${record.slug}?invite=${encodeURIComponent(inviteToken)}`
                : `/projects/${record.slug}`
            }
          />}
          {outcome.permissions.canEdit && (
            <Link
              href={`/projects/${encodeURIComponent(record.slug)}/edit`}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
            >
              Edit Requirements
            </Link>
          )}
          {user && user.id !== record.authorId && (
            <ReportButton targetType="PROJECT" targetId={record.id} inviteToken={inviteToken} />
          )}
        </div>
      </div>

      {sampleVisual && (
        <figure className="sample-illustration-card overflow-hidden rounded-2xl border border-dashed border-amber-400/45 bg-[#111725]">
          <img
            src={sampleVisual.src}
            alt={sampleVisual.altText}
            className="max-h-[420px] w-full object-cover"
          />
          <figcaption className="sample-illustration-caption px-4 py-2.5 font-mono text-xs text-amber-200">
            {sampleVisual.provenanceLabel}
          </figcaption>
        </figure>
      )}

      <ProjectImagesManager
        slug={record.slug}
        canManage={outcome.permissions.canEdit}
        canReport={Boolean(user)}
        inviteToken={inviteToken}
        uploadsEnabled={config.imageUploadsEnabled}
        initialImages={visibleImages}
        projectTitle={record.title}
        projectDescription={record.description}
        projectVisibility={record.visibility}
        aiPixelArtEnabled={showAiPixelArt}
        aiAllowPrivateProjects={config.aiAllowPrivateProjects}
        aiRequirePro={config.aiRequirePro}
        isProActive={isProMemberActive(user)}
        aiPixelArtMonthlyLimit={config.aiPixelArtMonthlyLimit}
        aiArtProcessor={config.aiArtProcessor}
      />

      <section className="requirement-list rounded-2xl border border-slate-800 bg-[#111725] p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            Structured Requirements ({record.requirements.length})
          </h2>
          {acceptedSolution && (
            <a
              href={acceptedAnchor ?? "#proposed-solutions"}
              className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300 hover:underline"
            >
              <CheckCircle2 size={12} aria-hidden="true" />
              <span>
                {acceptedSolution.responses.filter((r) => r.status === "MET").length}/{record.requirements.length} verified by @{acceptedSolution.authorLabel}
              </span>
            </a>
          )}
        </div>
        <ul className="mt-4 space-y-2.5">
          {record.requirements.map((item) => {
            const coverage = acceptedCoverageByReq.get(item.id);
            return (
              <li
                key={item.id}
                className="flex items-start gap-3 rounded-xl border border-slate-800 bg-[#0d111a] px-4 py-3"
              >
                <span
                  className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold ${
                    item.priority === "MUST_HAVE"
                      ? "border border-sky-400/40 bg-sky-400/15 text-sky-300"
                      : "border border-slate-700 bg-slate-800 text-slate-400"
                  }`}
                >
                  {item.priority === "MUST_HAVE" ? "MUST" : "NICE"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="text-sm font-medium text-slate-100">{item.title}</div>
                    {coverage && (
                      <a
                        href={acceptedAnchor ?? "#proposed-solutions"}
                        title={coverage.notes ?? `Marked ${coverage.status} in accepted solution`}
                        className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-bold ${
                          coverage.status === "MET"
                            ? "border border-emerald-400/40 bg-emerald-400/15 text-emerald-300"
                            : coverage.status === "PARTIAL"
                              ? "border border-amber-400/40 bg-amber-400/15 text-amber-300"
                              : "border border-sky-400/35 bg-sky-400/10 text-sky-300"
                        }`}
                      >
                        {coverage.status === "MET" && <CheckCircle2 size={11} aria-hidden="true" />}
                        <span>{coverage.status}</span>
                      </a>
                    )}
                  </div>
                  {item.details && (
                    <div className="mt-1">
                      <RichText text={item.details} compact />
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </section>

      <section className="deliverable rounded-2xl border border-dashed border-sky-400/35 bg-[#0d111a] p-6">
        <h2 className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
          <Sparkles size={13} aria-hidden="true" />
          Desired Deliverable
        </h2>
        <div className="mt-2.5">
          <RichText text={record.deliverable} />
        </div>
      </section>

      <AcceptanceHarnessPanel
        slug={record.slug}
        inviteToken={inviteToken}
        checks={parsedAcceptanceChecks}
      />

      <BuildingNowPanel
        slug={record.slug}
        inviteToken={inviteToken}
        projectStatus={record.status}
        currentUserId={user?.id ?? null}
        isRequester={isRequester}
        readOnly={readOnly}
        claims={visibleBuilderClaims}
      />

      <ProjectDiscussionPanel
        slug={record.slug}
        inviteToken={inviteToken}
        projectStatus={record.status}
        currentUserId={user?.id ?? null}
        currentUserRole={user?.role ?? null}
        isRequester={isRequester}
        readOnly={readOnly}
        comments={visibleProjectComments}
      />

      <ServicePledgesPanel
        slug={record.slug}
        inviteToken={inviteToken}
        appName={config.appName}
        projectStatus={record.status}
        currentUserId={user?.id ?? null}
        isAuthenticated={Boolean(user)}
        pledges={visiblePledges}
      />

      <ProjectAlternativesPanel
        key={JSON.stringify([record.id, record.requirements.map(r => r.id), user?.id, record.visibility])}
        requirementIds={record.requirements.map(r => r.id)}
        slug={record.slug}
        inviteToken={inviteToken}
        projectTitle={record.title}
        projectDescription={record.description}
        projectDeliverable={record.deliverable}
        projectTags={record.tags}
        projectVisibility={record.visibility}
        requirements={record.requirements.map((r) => ({
          title: r.title,
          priority: r.priority,
        }))}
        initialAlternatives={visibleAlternatives}
        currentUserId={user?.id ?? null}
        currentUserRole={user?.role ?? null}
        isRequester={isRequester}
        readOnly={readOnly}
        aiDiscoveryEnabled={showAiDiscovery}
        aiDiscoveryProcessor={config.aiDiscoveryProcessor}
        aiDiscoveryAllowPrivateProjects={config.aiDiscoveryAllowPrivateProjects}
        isProActive={isProMemberActive(user)}
      />

      <SolutionsPanel
        slug={record.slug}
        inviteToken={inviteToken}
        projectStatus={record.status}
        hasFundedBounty={Boolean(record.bounty && record.bounty.status === "FUNDED")}
        bountyProvider={record.bounty?.provider ?? null}
        currentUserId={user?.id ?? null}
        isRequester={isRequester}
        acceptedReadmeBadgeMarkdown={acceptedReadmeBadgeMarkdown}
        requirements={record.requirements.map((r) => ({
          id: r.id,
          title: r.title,
          priority: r.priority,
        }))}
        solutions={visibleSolutions}
      />

      {!readOnly && (record.status === "OPEN" || record.status === "EVALUATING") && !isRequester && (
        <SolutionProposalForm
          slug={record.slug}
          inviteToken={inviteToken}
          viewerLatestSolutionStatus={viewerLatestSolutionStatus}
          requirements={record.requirements.map((r) => ({
            id: r.id,
            title: r.title,
            priority: r.priority,
          }))}
          isAuthenticated={Boolean(user)}
          alignmentTool={record.visibility === "PUBLIC" ? config.specAlignmentTool : null}
        />
      )}

      {outcome.permissions.canManageInvites && project && (
        <PrivateInviteManager
          slug={record.slug}
          appUrl={config.appUrl}
          restrictedBeta={config.restrictedBeta}
          selfEnrollBeta={config.selfEnrollBeta}
          key={visibleInvites.map(i => i.id).join(",")}
          initialInvites={visibleInvites.map((inv) => ({
            id: inv.id,
            email: inv.email,
            sharePath: buildInviteSharePath(record.slug, inv.token, config.restrictedBeta),
            expiresAt: inv.expiresAt ? inv.expiresAt.toISOString() : null,
            revokedAt: inv.revokedAt ? inv.revokedAt.toISOString() : null,
            createdAt: inv.createdAt.toISOString(),
            unavailableInBeta: config.restrictedBeta === true
              && (!inv.email || !isEmailAllowedForInstance(inv.email, config)),
          }))}
        />
      )}
    </div>
  );
}
