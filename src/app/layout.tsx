import { canAccessAiPilot } from "@/lib/ai/pilot";
import { site } from "@/lib/site";
import type { Metadata } from "next";
import Link from "next/link";
import { Plus } from "lucide-react";
import { ComposerModalButton, ComposerModalHost } from "@/components/ComposerModal";
import { NotificationsMenu } from "@/components/NotificationsMenu";
import { UserAvatar } from "@/components/UserAvatar";
import { buildSiteMetadata } from "@/lib/account-summary";
import { getCurrentEntitlementUser, signOut } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { defaultLook, previewEnabled } from "@/lib/design-preview";
import { canOfferBounty, isProMemberActive } from "@/lib/entitlements";
import { THEME_INIT_SCRIPT } from "@/lib/theme-mode";
import "./globals.css";
import "./townsquare.css";

const SYSTEM_DEFAULT_THEME_SCRIPT =
  "try{delete document.documentElement.dataset.theme;}catch(e){}";

export function generateMetadata(): Metadata {
  return buildSiteMetadata(getConfig());
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const showAi = canAccessAiPilot(user) &&
    (!config.aiRequirePro || isProMemberActive(user) || config.proBillingEnabled || config.billingProvider === "mock");
  const billingEnabled = config.platformMode === "hosted" && config.billingProvider === "mock";
  const showSyntheticDemoBanner =
    config.authDevLogin || (config.platformMode === "hosted" && config.billingProvider === "mock");
  const showReadOnlyPreviewBanner =
    !showSyntheticDemoBanner && config.allowReadOnlyPreview && config.enabledSsoProviders.length === 0;
  const isPreview = previewEnabled(config.appUrl);
  const PreviewBar = isPreview
    ? (await import("@/components/DesignPreview")).DesignPreview
    : null;

  return (
    <html lang="en" data-look={defaultLook} suppressHydrationWarning>
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: user ? THEME_INIT_SCRIPT : SYSTEM_DEFAULT_THEME_SCRIPT,
          }}
        />
        {isPreview && <link rel="stylesheet" href="/api/dev-preview-css" />}
      </head>
      <body className="min-h-screen antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-sky-400 focus:px-4 focus:py-2 focus:text-sm focus:font-bold focus:text-slate-950"
        >
          Skip to main content
        </a>

        {showSyntheticDemoBanner && (
          <div
            role="note"
            className="border-b border-amber-400/30 bg-amber-400/10 px-4 py-1.5 text-center font-mono text-[11px] text-amber-200"
          >
            {config.authDevLogin ? "LOCAL DEVELOPMENT LOGIN" : "MOCK BILLING"} · No real charges or payouts.
          </div>
        )}

        {showReadOnlyPreviewBanner && (
          <div
            role="note"
            className="border-b border-sky-400/30 bg-sky-400/10 px-4 py-1.5 text-center font-mono text-[11px] text-sky-200"
          >
            READ-ONLY PREVIEW · Sign-in, posting and payments are disabled.
          </div>
        )}

        {PreviewBar && <PreviewBar />}

        <header className="sticky top-0 z-40 border-b border-slate-800/80 bg-[#07090e]/85 backdrop-blur-md">
          <span className="brand-header-ribbon" aria-hidden="true" />
          <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-4 sm:px-6">
            <Link href="/" prefetch={Boolean(user)} className="brand-lockup flex items-center gap-2.5 font-bold tracking-tight text-slate-100">
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 64 64"
                aria-hidden="true"
                className="brand-mark-svg h-8 w-8 shrink-0 rounded-lg"
              >
                <defs>
                  <linearGradient id="brand-mark-g" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#2563eb" />
                    <stop offset="100%" stopColor="#10b981" />
                  </linearGradient>
                </defs>
                <rect width="64" height="64" rx="14" fill="url(#brand-mark-g)" />
                <circle cx="19" cy="21" r="4" fill="#ffffff" />
                <rect x="28" y="18" width="20" height="6" rx="3" fill="#ffffff" />
                <circle cx="19" cy="33" r="4" fill="#ffffff" fillOpacity="0.9" />
                <rect x="28" y="30" width="16" height="6" rx="3" fill="#ffffff" fillOpacity="0.9" />
                <circle cx="19" cy="45" r="4" fill="#ffffff" fillOpacity="0.75" />
                <rect x="28" y="42" width="12" height="6" rx="3" fill="#ffffff" fillOpacity="0.75" />
              </svg>
              <span className="shrink-0">{config.appName}</span>
              <span className="brand-tagline hidden border-l border-slate-700/70 pl-2.5 text-xs font-medium tracking-normal text-slate-400 md:inline">
                {site.tagline}
              </span>
              {config.platformMode === "self-hosted" && (
                <span className="rounded-full border border-sky-400/30 bg-sky-400/10 px-2 py-0.5 font-mono text-[11px] uppercase text-sky-300">
                  Self-Hosted
                </span>
              )}
            </Link>

            <nav aria-label="Primary" className="flex items-center gap-2.5 text-sm text-slate-300 sm:gap-3">
              <Link href="/spec-builder" className="hidden font-medium text-slate-300 hover:text-slate-100 sm:inline-flex">
                Spec Builder
              </Link>
              {!showReadOnlyPreviewBanner && <ComposerModalButton className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3.5 py-1.5 font-semibold text-slate-950">
                <Plus size={15} aria-hidden="true" />
                Post Requirements
              </ComposerModalButton>}
              {user ? (
                <div className="header-account-actions flex items-center gap-2">
                  <NotificationsMenu userId={user.id} />
                  <Link
                    href="/account"
                    className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-900 py-1 pl-1.5 pr-3 text-xs text-slate-200 hover:border-sky-400/50 hover:text-sky-200"
                  >
                    <UserAvatar
                      image={user.image}
                      label={user.username ?? user.name ?? user.email}
                      size="xs"
                    />
                    <span>{user.username ? `@${user.username}` : "My Account"}</span>
                  </Link>
                  <form
                    action={async () => {
                      "use server";
                      await signOut({ redirectTo: "/" });
                    }}
                  >
                    <button
                      type="submit"
                      className="rounded-lg border border-slate-800 bg-slate-950 px-2.5 py-1 text-xs font-medium text-slate-400 hover:border-rose-400/50 hover:text-rose-200"
                    >
                      Sign out
                    </button>
                  </form>
                </div>
              ) : showReadOnlyPreviewBanner ? null : (
                  <Link
                    href="/signin"
                    className="rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-1.5 font-medium text-slate-100 hover:border-sky-400/50"
                  >
                    Sign In
                  </Link>
              )}
            </nav>
          </div>
        </header>

        <main id="main-content" tabIndex={-1} className="mx-auto max-w-6xl px-6 py-8">
          {children}
        </main>

        <footer className="border-t border-slate-800/70 py-5 text-xs text-slate-400">
          <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-6">
            <span>{config.appName} — {site.tagline}</span>
            <nav aria-label="Legal and privacy" className="flex flex-wrap items-center gap-4">
              <Link href="/post-an-idea" className="hover:text-slate-200 hover:underline">Post an Idea</Link>
              <Link href="/ai-coding-specs" className="hover:text-slate-200 hover:underline">AI Coding Specs</Link>
              <Link href="/spec-builder" className="hover:text-slate-200 hover:underline">Spec Builder</Link>
              {user?.role === "ADMIN" && (
                <Link href="/admin/moderation" className="hover:text-slate-200 hover:underline">Review flags</Link>
              )}
              <Link href="/moderation" className="hover:text-slate-200 hover:underline">Moderation policy</Link>
              <Link href="/privacy" className="hover:text-slate-200 hover:underline">
                Privacy Policy
              </Link>
              {config.selfEnrollBeta && <>
                <Link href="/about" className="hover:underline">About</Link>
                <Link href="/terms" className="hover:underline">Terms</Link>
              </>}
              {!user && !showReadOnlyPreviewBanner && (
                <Link href="/signin" className="hover:text-slate-200 hover:underline">Sign In</Link>
              )}
            </nav>
          </div>
        </footer>

        <ComposerModalHost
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
      </body>
    </html>
  );
}
