import { canAccessAiPilot } from "@/lib/ai/pilot";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { canBrowsePublic, canOfferBounty, isProMemberActive } from "@/lib/entitlements";
import { QuickAddComposer } from "@/components/QuickAddComposer";

export function generateMetadata(): Metadata {
  const config = getConfig();
  return {
    title: `Post Requirements — ${config.appName}`,
    description: `Draft and publish structured project requirements on ${config.appName}.`,
  };
}

export default async function NewProjectPage() {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);

  if (config.allowReadOnlyPreview && !config.enabledSsoProviders.length) redirect("/");

  if (!canBrowsePublic(user, config)) {
    redirect("/signin?returnTo=/projects/new");
  }

  const showAi = canAccessAiPilot(user) &&
    (!config.aiRequirePro || isProMemberActive(user) || config.proBillingEnabled || config.billingProvider === "mock");
  const billingEnabled = config.platformMode === "hosted" && config.billingProvider === "mock";

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-3 py-1 font-mono text-xs uppercase text-sky-300">
          Signal Before Code
        </span>
        <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-slate-100">
          Post Structured Requirements
        </h1>
        <p className="mt-2 text-sm text-slate-400">
          Projects are public by default so the community can upvote shared needs, and privacy settings are available
          to every account holder. Any service pledges or project sponsorships are coordinated directly off-platform.
        </p>
      </div>

      <QuickAddComposer
        draftStorageEnabled={!config.restrictedBeta}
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
