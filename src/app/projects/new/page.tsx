import { canAccessAiPilot } from "@/lib/ai/pilot";
import { buildRemixProjectDraft, type RemixProjectDraft } from "@/lib/acceptance-harness";
import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic, canOfferBounty, isProMemberActive } from "@/lib/entitlements";
import { resolveProjectDetailAccess } from "@/lib/projects-service";
import { QuickAddComposer } from "@/components/QuickAddComposer";

export function generateMetadata(): Metadata {
  const config = getConfig();
  return {
    title: `Post Requirements — ${config.appName}`,
    description: `Draft and publish structured project requirements on ${config.appName}.`,
  };
}

interface NewProjectPageProps {
  searchParams?: Promise<{ remix?: string | string[]; invite?: string | string[] }>;
}

export default async function NewProjectPage({ searchParams }: NewProjectPageProps) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);

  if (config.allowReadOnlyPreview && !config.enabledSsoProviders.length) redirect("/");

  if (!canBrowsePublic(user, config)) {
    redirect("/signin?returnTo=/projects/new");
  }

  const resolvedSearch = searchParams ? await searchParams : {};
  const remixSlug = typeof resolvedSearch.remix === "string" ? resolvedSearch.remix.trim() : "";
  const inviteToken = typeof resolvedSearch.invite === "string" ? resolvedSearch.invite.trim() : undefined;

  let initialRemix: RemixProjectDraft | null = null;
  if (remixSlug) {
    const source = await db.project
      .findUnique({
        where: { slug: remixSlug },
        select: {
          id: true,
          slug: true,
          authorId: true,
          title: true,
          description: true,
          deliverable: true,
          acceptanceChecks: true,
          tags: true,
          visibility: true,
          status: true,
          voteCount: true,
          requirements: {
            orderBy: { order: "asc" },
            select: { order: true, title: true, details: true, priority: true },
          },
          acceptedSolution: { select: { authorId: true } },
          invites: {
            select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
          },
        },
      })
      .catch(() => null);

    const access = resolveProjectDetailAccess({
      user,
      project: source
        ? { ...source, acceptedSolutionAuthorId: source.acceptedSolution?.authorId ?? null }
        : null,
      config,
      inviteToken,
    });
    if (access.ok && source) {
      initialRemix = buildRemixProjectDraft({
        slug: source.slug,
        title: source.title,
        description: source.description,
        deliverable: source.deliverable,
        acceptanceChecks: source.acceptanceChecks,
        tags: source.tags,
        visibility: source.visibility,
        requirements: source.requirements,
      });
    }
  }

  const showAi = canAccessAiPilot(user) &&
    (!config.aiRequirePro || isProMemberActive(user) || config.proBillingEnabled || config.billingProvider === "mock");
  const billingEnabled = config.platformMode === "hosted" && config.billingProvider === "mock";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 font-mono text-xs uppercase text-sky-300">
          {initialRemix ? "Spec Remix" : "Signal Before Code"}
        </span>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-100">
          {initialRemix ? "Remix Structured Requirements" : "Post Structured Requirements"}
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          Projects are public by default so the community can upvote shared needs, and privacy settings are available
          to every account holder. Any service pledges or project sponsorships are coordinated directly off-platform.{" "}
          <Link href="/spec-builder?mode=guide" className="text-sky-300 hover:underline">
            Prefer a guided interview or want to check existing solutions first? Try Guide me →
          </Link>
        </p>
      </div>

      <QuickAddComposer
        draftStorageEnabled={!config.restrictedBeta}
        initialRemix={initialRemix}
        isAuthenticated={Boolean(user)}
        isProActive={isProMemberActive(user)}
        canOfferBounty={canOfferBounty(user, config)}
        billingEnabled={billingEnabled}
        uploadsEnabled={config.imageUploadsEnabled}
        isMockBilling={config.billingProvider === "mock"}
        proAnnualPriceLabel={config.proAnnualPriceLabel}
        aiSpecAssistEnabled={showAi && config.aiSpecAssistEnabled}
        aiPixelArtEnabled={showAi && config.aiPixelArtEnabled}
        aiSpecProcessor={config.aiSpecProcessor}
        aiArtProcessor={config.aiArtProcessor}
        aiAllowPrivateProjects={config.aiAllowPrivateProjects}
        aiRequirePro={config.aiRequirePro}
        aiSpecMonthlyLimit={config.aiSpecMonthlyLimit}
        aiPixelArtMonthlyLimit={config.aiPixelArtMonthlyLimit}
      />
    </div>
  );
}
