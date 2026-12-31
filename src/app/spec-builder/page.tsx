import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SpecBuilderWorkbench } from "@/components/SpecBuilderWorkbench";
import { loadAiAssistConfig } from "@/lib/ai/config";
import { loadAiDiscoveryConfig } from "@/lib/ai/discovery-config";
import { canAccessAiPilot } from "@/lib/ai/pilot";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { isPublicDiscoveryEnabled } from "@/lib/discovery";
import { canBrowsePublic, isProMemberActive } from "@/lib/entitlements";
import { serializeJsonLd } from "@/lib/json-ld";
import { peekPerUserMonthlyQuota } from "@/lib/write-rate-limit";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  const config = getConfig();
  const title = `Free Software Requirements & AI Spec Builder — ${config.appName}`;
  const description =
    "Draft a structured software specification in your browser with Must-Have criteria, completeness scoring, and 1-click Markdown or JSON export for Claude Code, Codex, and human builders. No sign-up required.";
  const indexable = isPublicDiscoveryEnabled(config);
  return {
    title,
    description,
    ...(indexable
      ? {
          alternates: { canonical: "/spec-builder" },
          openGraph: {
            type: "website",
            title,
            description,
            url: "/spec-builder",
            images: [{ url: "/og-card.png", width: 1200, height: 630, alt: title }],
          },
          twitter: {
            card: "summary_large_image",
            title,
            description,
            images: ["/og-card.png"],
          },
        }
      : { robots: { index: false, follow: false } }),
  };
}

interface SpecBuilderPageProps {
  searchParams?: Promise<{ mode?: string | string[]; example?: string | string[] }>;
}

export default async function SpecBuilderPage({ searchParams }: SpecBuilderPageProps) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(user, config)) {
    redirect("/signin?returnTo=/spec-builder");
  }

  const resolvedSearch = searchParams ? await searchParams : {};
  const rawMode = Array.isArray(resolvedSearch.mode) ? resolvedSearch.mode[0] : resolvedSearch.mode;
  const rawExample = Array.isArray(resolvedSearch.example)
    ? resolvedSearch.example[0]
    : resolvedSearch.example;
  const initialMode = rawMode === "guide" ? "guide" : "direct";
  const initialPresetId = typeof rawExample === "string" ? rawExample.trim() : null;
  const isProActive = isProMemberActive(user);
  const aiPilotAllowed = Boolean(user) && canAccessAiPilot(user);
  const showProOrUpgrade = !config.aiRequirePro || isProActive || config.proBillingEnabled || config.billingProvider === "mock";
  const aiInterviewEnabled = config.aiSpecAssistEnabled && aiPilotAllowed && showProOrUpgrade;
  const aiDiscoveryEnabled = config.aiDiscoveryEnabled && aiPilotAllowed && showProOrUpgrade;

  let initialDiscoveryQuota: { remaining: number; limit: number; resetAt?: string } | null = null;
  let initialSharedDiscoveryQuota: { remaining: number; limit: number; resetAt?: string } | null = null;
  let initialInterviewQuota: { remaining: number; limit: number; resetAt?: string } | null = null;

  if (user && (aiDiscoveryEnabled || aiInterviewEnabled)) {
    const aiConfig = loadAiAssistConfig(process.env, {
      allowReadOnlyPreview: config.allowReadOnlyPreview,
    });
    if (aiDiscoveryEnabled) {
      const discoveryConfig = loadAiDiscoveryConfig(process.env, {
        allowReadOnlyPreview: config.allowReadOnlyPreview,
        aiConfig,
      });
      if (discoveryConfig.enabled && (!discoveryConfig.requirePro || isProActive)) {
        const snap = await peekPerUserMonthlyQuota({
          bucket: "ai-discovery-monthly",
          userId: user.id,
          maxRequests: discoveryConfig.monthlyLimit,
          dailyAttempts: discoveryConfig.dailyAttempts,
        }).catch(() => null);
        if (snap) {
          initialDiscoveryQuota = snap.personal;
          initialSharedDiscoveryQuota = snap.shared;
        }
      }
    }
    if (aiInterviewEnabled && aiConfig.specAssistEnabled && (!aiConfig.requirePro || isProActive)) {
      const snap = await peekPerUserMonthlyQuota({
        bucket: "ai-spec-monthly",
        userId: user.id,
        maxRequests: aiConfig.specMonthlyLimit,
        dailyAttempts: aiConfig.specDailyAttempts,
      }).catch(() => null);
      if (snap) {
        initialInterviewQuota = snap.personal;
      }
    }
  }

  const origin = config.appUrl.replace(/\/+$/, "");
  const jsonLd =
    isPublicDiscoveryEnabled(config) && /^https?:\/\//.test(origin)
      ? serializeJsonLd({
          "@context": "https://schema.org",
          "@type": "WebApplication",
          name: `${config.appName} Free Spec Builder`,
          applicationCategory: "DeveloperApplication",
          operatingSystem: "Web",
          url: `${origin}/spec-builder`,
          isAccessibleForFree: true,
          offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
          description:
            "Browser-only software requirements template builder and completeness checker that exports AI-ready Markdown and getreqs.spec.v1 JSON without requiring an account.",
        })
      : null;

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      )}

      <header className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full border border-sky-400/35 bg-sky-400/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-300">
            Free · Runs Locally in Browser · No Sign-Up
          </span>
        </div>
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-100 sm:text-4xl">
          Software Requirements &amp; AI Spec Builder
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-400">
          Turn a rough app idea or engineering task into a crisp, unambiguous specification with itemized{" "}
          <strong className="text-slate-200">Must-Have</strong> and{" "}
          <strong className="text-slate-200">Nice-to-Have</strong> criteria, optional acceptance checks, and
          1-click Markdown or <code className="font-mono text-sky-300">getreqs.spec.v1</code> JSON export ready
          for Claude Code, Codex, or human developers. Drafting is local. Catalog search sends search terms to this site. Optional AI tools send the details shown before each request.
        </p>
      </header>

      <SpecBuilderWorkbench
        appName={config.appName}
        draftStorageEnabled={!config.restrictedBeta}
        initialMode={initialMode}
        initialPresetId={initialPresetId}
        aiInterviewEnabled={aiInterviewEnabled}
        aiDiscoveryEnabled={aiDiscoveryEnabled}
        aiSpecProcessor={config.aiSpecProcessor}
        aiDiscoveryProcessor={config.aiDiscoveryProcessor}
        isProActive={isProActive}
        initialDiscoveryQuota={initialDiscoveryQuota}
        initialSharedDiscoveryQuota={initialSharedDiscoveryQuota}
        initialInterviewQuota={initialInterviewQuota}
      />

      <section className="grid gap-4 rounded-2xl border border-slate-800 bg-[#111725] p-6 text-xs leading-relaxed text-slate-400 md:grid-cols-3">
        <div className="space-y-1.5">
          <h2 className="text-sm font-bold text-slate-100">Why itemized requirements work</h2>
          <p>
            Vague one-line prompts produce mismatched apps. Numbered <code className="font-mono text-sky-300">REQ-1</code>{" "}
            criteria let both humans and coding agents verify every constraint before shipping.
          </p>
        </div>
        <div className="space-y-1.5">
          <h2 className="text-sm font-bold text-slate-100">Need someone to build it?</h2>
          <p>
            Publish your finished spec on {config.appName} to collect community votes,
            clarify edge cases, and compare working solutions side by side.{" "}
            <Link href="/post-an-idea" className="text-sky-300 hover:underline">
              Read the idea guide →
            </Link>
          </p>
        </div>
        <div className="space-y-1.5">
          <h2 className="text-sm font-bold text-slate-100">Building with AI coding agents?</h2>
          <p>
            Every public {config.appName} spec also provides a safe <code className="font-mono text-sky-300">--dry-run</code>{" "}
            acceptance harness and a live SVG coverage badge for your GitHub README.{" "}
            <Link href="/ai-coding-specs" className="text-sky-300 hover:underline">
              See the builder guide →
            </Link>
          </p>
        </div>
      </section>
    </div>
  );
}
