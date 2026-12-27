import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { DeviceSignIn } from "@/components/DeviceSignIn";
import { deviceEnabled } from "@/lib/email-device";
import { EmailAuthForm } from "@/components/EmailAuthForm";
import { betaEnrollmentVersion } from "@/lib/beta-access";
import { pendingBetaUserId, enrollBeta, getCurrentEntitlementUser, signIn, signOut } from "@/lib/auth";
import { getConfig, type SsoProviderId } from "@/lib/config";
import { db } from "@/lib/db";
import { generateDefaultUsernameBase } from "@/lib/profile-service";
import { sanitizeReturnPath } from "@/lib/validation";

export function generateMetadata(): Metadata {
  const config = getConfig();
  return {
    title: `Sign in — ${config.appName}`,
    description: `Sign in to ${config.appName} to post public or private requirements, vote on shared needs, and compare solutions.`,
  };
}

const PROVIDER_LABELS: Record<Exclude<SsoProviderId, "dev-credentials">, string> = {
  google: "Sign In with Google",
  github: "Sign In with GitHub",
  "microsoft-entra-id": "Sign In with Microsoft",
  oidc: "Sign In with Workplace Account",
};

const PROVIDER_ARIA_LABELS: Record<Exclude<SsoProviderId, "dev-credentials">, string> = {
  google: "Sign In with Google",
  github: "Sign In with GitHub",
  "microsoft-entra-id": "Sign In with Microsoft",
  oidc: "Sign In with Workplace Account",
};

interface SignInPageProps {
  searchParams: Promise<{
    returnTo?: string | string[];
    draft?: string;
    resume?: string;
    error?: string | string[];
    verified?: string | string[];
    resetToken?: string | string[];
  }>;
}

export default async function SignInPage({ searchParams }: SignInPageProps) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const version = betaEnrollmentVersion(config);
  const pending = config.restrictedBeta && version && !user ? await pendingBetaUserId() : null;
  const pendingProfile =
    pending && db.user?.findUnique
      ? await db.user
          .findUnique({ where: { id: pending }, select: { username: true, name: true, email: true } })
          .catch(() => null)
      : null;
  const suggestedUsername =
    pendingProfile?.username ??
    (pendingProfile ? generateDefaultUsernameBase(pendingProfile.name, pendingProfile.email) : "");
  const params = await searchParams;
  const returnTo = sanitizeReturnPath(params.returnTo, "/");
  if (user && params.resume === "1") redirect(returnTo);
  const localExamples = config.authDevLogin && process.env.REQCORE_LOCAL_EXAMPLES === "1" && config.appUrl === "http://localhost:3000";
  const providerReturn = config.restrictedBeta && !user ? `/signin?resume=1&returnTo=${encodeURIComponent(returnTo)}` : returnTo;
  const hasDraft = !config.restrictedBeta && params.draft === "1";

  const oauthProviders = (config.allowReadOnlyPreview || pending || !version ? [] : config.enabledSsoProviders).filter(
    (p): p is Exclude<SsoProviderId, "dev-credentials"> => p !== "dev-credentials",
  );

  return (
    <div className="mx-auto grid max-w-4xl items-start gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,26rem)]">
      <section aria-label={`How ${config.appName} works`} className="signin-overview space-y-5 rounded-2xl border border-slate-800 bg-[#111725] p-6 sm:p-7">
        <div className="space-y-2">
          <p className="font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
            Requirements first
          </p>
          <h2 className="text-xl font-bold text-slate-100">
            Turn clear needs into comparable solutions
          </h2>
          <p className="text-sm leading-relaxed text-slate-400">
            AI made implementation abundant. {config.appName} focuses on defining what should be built, prioritizing shared needs, and evaluating deliverables against itemized criteria.
          </p>
        </div>

        <ol className="space-y-3 text-sm">
          <li className="rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
            <div className="font-semibold text-slate-100">1. Specify the problem &amp; requirements</div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Break a need into Must-Have and Nice-to-Have requirements plus the exact deliverable you want. Keep projects public by default or set them to invite-only private.
            </p>
          </li>
          <li className="rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
            <div className="font-semibold text-slate-100">2. Let community signal rank priorities</div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Every verified member gets one equal vote on public specs so builders can spot high-demand problems quickly.
            </p>
          </li>
          <li className="rounded-xl border border-slate-800 bg-[#0d111a] p-3.5">
            <div className="font-semibold text-slate-100">3. Review proposals &amp; accept the winner</div>
            <p className="mt-1 text-xs leading-relaxed text-slate-400">
              Builders map each proposal directly to your requirements. Discuss revisions, shortlist candidates, and accept the solution that delivers.
            </p>
          </li>
        </ol>
      </section>

      <div className="signin-card mx-auto w-full max-w-md rounded-2xl border border-slate-800 bg-[#111725] p-7 shadow-2xl lg:mx-0">
      <h1 className="text-2xl font-bold text-slate-100">Sign in to {config.appName}</h1>
      <p className="mt-1.5 text-sm text-slate-400">
        {config.requireAuthToBrowse
          ? `Sign in to browse the ${config.appName} Feed, post public or private requirements, vote equally, and propose solutions.`
          : "Sign in to post public or private requirements, vote equally, and propose solutions."}
      </p>

      {config.selfEnrollBeta && !version && (
        <p className="signin-eligibility mt-3 text-sm text-slate-300">Beta enrollment is currently closed.</p>
      )}

      {config.restrictedBeta && version && (
        <p className="signin-eligibility mt-3 text-sm text-slate-300">
          {config.selfEnrollBeta
            ? `Join ${config.appName} with a verified account (Google, GitHub, or email).`
            : "Restricted beta. Use your invited verified account."}
          {" "}Adults 18+ only. Sign in only if you meet this requirement.
        </p>
      )}

      {params.verified === "1" && (
        <p role="status" className="mt-4 rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-200">
          Your email address is verified. Sign in below to continue.
        </p>
      )}
      {params.verified === "invalid" && (
        <p role="alert" className="mt-4 rounded-lg border border-rose-400/35 bg-rose-400/10 px-3 py-2 text-xs text-rose-200">
          That verification link is invalid or expired. Register again to request a fresh link.
        </p>
      )}

      {pending && version && (
        <div className="mt-5 space-y-4 text-sm text-slate-200">
          <h2 className="font-semibold">Before you join {config.appName}</h2>
          <form className="space-y-4" action={async (data: FormData) => {
            "use server";
            const ok = await enrollBeta(pending, data);
            redirect(ok ? returnTo : "/signin?error=enrollment");
          }}>
            <input type="hidden" name="rulesVersion" value={version} />
            <div>
              <label htmlFor="enroll-username" className="mb-1 block text-xs font-semibold text-slate-300">
                Choose your @username (handle)
              </label>
              <input
                id="enroll-username"
                name="username"
                type="text"
                defaultValue={suggestedUsername}
                maxLength={30}
                placeholder="e.g. alex-dev"
                className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
              />
              <p className="mt-1 text-[11px] text-slate-400">
                Shown on public posts and proposals. You can change it anytime in Account.
              </p>
            </div>
            <label className="block"><input required type="checkbox" name="adult" value="yes" /> I am at least 18 years old.</label>
            <label className="block"><input required type="checkbox" name="content" value="yes" /> I agree to post only non-sensitive content, including in private projects and linked material. I will leave out credentials, confidential information and sensitive personal details.</label>
            {config.selfEnrollBeta && (
              <label className="block">
                <input required type="checkbox" name="terms" value="yes" /> I agree to the{" "}
                <Link className="underline" href="/terms">beta terms</Link>.
              </label>
            )}
            <p>All members can see public work. Read our <Link className="underline" href="/privacy">privacy notice</Link> and <Link className="underline" href="/moderation">moderation policy</Link>.</p>
            <button className="w-full rounded-lg bg-sky-300 p-3 font-bold text-slate-950">Join {config.appName}</button>
          </form>
          <form action={async () => {
            "use server";
            await signOut({ redirectTo: "/signin" });
          }}>
            <button className="underline">Decline and sign out</button>
          </form>
        </div>
      )}

      {params.error && (
        <p role="alert" className="mt-4 text-sm text-rose-300">
          Sign-in didn’t finish. Try again with the verified account you used here before.
        </p>
      )}

      {user && (
        <div
          role="status"
          className="mt-4 space-y-3 rounded-lg border border-sky-400/35 bg-sky-400/10 p-3.5 text-xs text-sky-100"
        >
          <p>
            Signed in as <span className="font-mono font-semibold">{user.email}</span> ({user.accountTier}).
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/account"
              className="rounded-md bg-gradient-to-r from-sky-400 to-emerald-400 px-3 py-1.5 font-bold text-slate-950"
            >
              My Projects &amp; Solutions
            </Link>
            <form
              action={async () => {
                "use server";
                await signOut({ redirectTo: "/signin" });
              }}
            >
              <button
                type="submit"
                className="rounded-md border border-slate-700 bg-slate-900 px-3 py-1.5 font-semibold text-slate-200 hover:border-rose-400/50"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      )}

      {hasDraft && (
        <div className="mt-4 rounded-lg border border-emerald-400/30 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-300">
          Use this same tab to review your saved draft after sign-in. You may need to select attachments again.
        </div>
      )}

      {!pending && <p className="mt-3 text-xs text-slate-300">
        <Link href="/moderation" className="underline">Moderation policy and reporting guidelines</Link>
      </p>}

      <div className="mt-6 space-y-2.5">
        {oauthProviders.map((providerId) => (
          <form
            key={providerId}
            action={async () => {
              "use server";
              await signIn(providerId, { redirectTo: providerReturn });
            }}
          >
            <button
              type="submit"
              aria-label={providerId === "oidc" ? `Sign In with ${config.oidcDisplayName}` : PROVIDER_ARIA_LABELS[providerId]}
              className="w-full rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:brightness-105"
            >
              {providerId === "oidc" ? `Sign In (${config.oidcDisplayName})` : PROVIDER_LABELS[providerId]}
            </button>
            {providerId === "google" && (
              <p className="mt-1.5 text-center text-[11px] text-slate-400">
                Use your verified Google account. Signing in can create a profile and session before enrollment.
                {config.selfEnrollBeta && <> Read the <Link className="text-sky-300 underline hover:text-sky-200" href="/terms">terms</Link>. </>}
                Your name may appear on public posts. See our{" "}
                <Link href="/privacy" className="text-sky-300 underline hover:text-sky-200">
                  Privacy Policy
                </Link>
                .
              </p>
            )}
          </form>
        ))}

        {config.emailAuthEnabled && !pending && !user && (!config.restrictedBeta || Boolean(version)) && (
          <>
            {!params.resetToken && deviceEnabled(config) && <DeviceSignIn returnTo={providerReturn} />}
            <EmailAuthForm
              returnTo={providerReturn}
              initialResetToken={typeof params.resetToken === "string" ? params.resetToken : null}
            />
          </>
        )}

        {oauthProviders.length === 0 && !config.emailAuthEnabled && !pending && !localExamples && version && (
          <div className="rounded-lg border border-slate-800 bg-[#0d111a] p-4 text-xs leading-relaxed text-slate-400">
            {config.allowReadOnlyPreview && !config.authDevLogin ? (
              <>
                <div className="font-semibold text-slate-200">Read-Only Preview Mode</div>
                <p className="mt-1">
                  You can browse public requirements without signing in. Posting is unavailable.
                </p>
              </>
            ) : (
              <>
                Sign-in is temporarily unavailable. Please try again later.
              </>
            )}
          </div>
        )}

        {localExamples && (
          <form
            className="space-y-3"
            action={async (data: FormData) => {
              "use server";
              await signIn("dev-credentials", { email: String(data.get("role")), redirectTo: returnTo });
            }}
          >
            <p className="text-sm text-slate-300">Local examples only. Choose a role to explore this workspace.</p>
            <button name="role" value="fixture-requester" className="w-full rounded-lg bg-sky-300 p-3 font-bold text-slate-950">
              Explore as requester
            </button>
            <button name="role" value="fixture-builder" className="w-full rounded-lg bg-emerald-300 p-3 font-bold text-slate-950">
              Explore as builder
            </button>
          </form>
        )}
        {config.authDevLogin && !localExamples && (
          <form
            className="mt-4 space-y-2 border-t border-slate-800 pt-4"
            action={async (formData: FormData) => {
              "use server";
              const email = String(formData.get("email") ?? "");
              await signIn("dev-credentials", { email, redirectTo: returnTo });
            }}
          >
            <label htmlFor="dev-email" className="block font-mono text-xs text-slate-400">
              Local Dev Login (AUTH_DEV_LOGIN=true)
            </label>
            <input
              id="dev-email"
              name="email"
              type="email"
              required
              placeholder="requester@example.invalid"
              className="w-full rounded-lg border border-slate-700 bg-[#07090e] px-3 py-2 text-sm text-slate-100"
            />
            <button
              type="submit"
              className="w-full rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2 text-sm font-bold text-slate-950"
            >
              Sign in (Local Dev)
            </button>
          </form>
        )}
      </div>
    </div>
    </div>
  );
}
