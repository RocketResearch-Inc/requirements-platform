import { deviceEnabled } from "@/lib/email-device";
import type { Metadata } from "next";
import Link from "next/link";
import { GOOGLE_MINIMAL_AUTH_PARAMS, shouldShortCircuitAnonymousSession } from "@/lib/auth-policy";
import { getConfig } from "@/lib/config";

export function generateMetadata(): Metadata {
  const config = getConfig();
  const title = `Privacy notice — ${config.appName}`;
  const description = "What sign-in, project visibility, account settings and browser storage mean for your data.";
  const ogImage = new URL("/og-card.png", config.appUrl).toString();
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: "/privacy",
      images: [{ url: ogImage, alt: config.appName }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImage],
    },
    ...(config.allowReadOnlyPreview || config.restrictedBeta ? { robots: { index: false, follow: false } } : {}),
  };
}

export default function PrivacyPolicyPage() {
  const config = getConfig();
  const preview = shouldShortCircuitAnonymousSession(config);
  const google = !config.allowReadOnlyPreview && config.enabledSsoProviders.includes("google");
  return (
    <article className="mx-auto max-w-3xl space-y-7 rounded-2xl border border-slate-800 bg-[#111725] p-6 text-sm leading-relaxed text-slate-300 sm:p-8">
      <header className="space-y-2 border-b border-slate-800 pb-5">
        <h1 className="text-2xl font-bold text-slate-100">{config.appName} privacy notice</h1>
        {preview && !config.restrictedBeta && <p>This read-only preview allows anonymous browsing. Sign-in is disabled.</p>}
        {deviceEnabled(config) && <p>For passwordless sign-in, we email an approval link. We use a temporary browser cookie and a one-time request record to sign in the requesting tab. Requests expire after ten minutes and expired records are cleared on subsequent requests.</p>}
      </header>

      {(config.aiSpecAssistEnabled || config.aiPixelArtEnabled || config.aiDiscoveryEnabled) && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Optional AI generation</h2>
          {config.aiSpecAssistEnabled && <p>Expanding a draft or requesting tailored interview follow-up questions sends your prompt, title, context, deliverable, tags, category, existing tools and checklist titles and priorities to {config.aiSpecProcessor}.</p>}
          {config.aiDiscoveryEnabled && <p>Running optional external solution discovery sends your specification title, problem context, deliverable, tags, named alternatives, rejected products and any reasons you provide, requirement titles and priorities to {config.aiDiscoveryProcessor}. {config.aiDiscoveryAllowPrivateProjects ? "This may also run on private drafts when you request it." : "External solution discovery is blocked for private specifications."}</p>}
          {config.aiDiscoveryEnabled && config.aiDiscoveryProcessor?.includes("Google Search") && (
            <p>Google retains search prompts, context and results for 30 days, including for debugging and testing. Grounded results and Search suggestions are shown only to you and are not saved to the project.</p>
          )}
          {config.aiPixelArtEnabled && <p>Generating project art sends your title, up to 600 context characters and style hint to {config.aiArtProcessor}.</p>}
          {config.aiAvatarEnabled && <p>Generating an AI avatar sends your idea and selected palette to {config.aiAvatarProcessor ?? config.aiArtProcessor}. {config.aiAvatarContextPolicy && "You can choose to include a non-personal username, display name or bio. Review the editable text and remove any personal, sensitive or confidential details. Only the preview text you explicitly approve is added for that request."} It uses the same allowance as project art. Instant emblems are generated in your browser. Saving a profile stores the chosen avatar with your account and it can appear publicly.</p>}
          <p>These requests happen only when you choose generation, even before publication. {config.aiAllowPrivateProjects
            ? "This also applies to private drafts."
            : "Generation is blocked for drafts marked private."} Keep sensitive information out. Provider retention and training policies may vary. Verify generated claims and usage rights before sharing.</p>
          {config.aiDataUseNotice && (
            <p>
              {config.aiDataUseNotice.text}
              {config.aiDataUseNotice.url && config.aiDataUseNotice.label && (
                <>{" "}<a className="underline" href={config.aiDataUseNotice.url}>{config.aiDataUseNotice.label}</a></>
              )}
            </p>
          )}
          <p>Production AI limits use database request times and hashed identifiers. The account allowance covers a rolling 30 days. Expired counters are cleared on the next check for that action.</p>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-slate-100">Who can see your work</h2>
        <p>
          {config.restrictedBeta
            ? config.selfEnrollBeta
              ? "When enrollment is open, joining requires a verified Google account, confirmation that you are at least 18, and agreement to the content rules and current beta terms. We record the version and acceptance time. Only signed-in members who have completed enrollment can browse public projects."
              : "Only signed-in beta members who complete enrollment may browse public projects. This instance checks your verified Google email against a configured list at sign-in and when loading sessions."
            : preview ? "The feed is public in this preview." : "You must sign in to browse the feed."}{" "}
          {config.requireAuthToBrowse
            ? "Public project pages also require sign-in on this instance."
            : "Anyone with a public project link can open the project, including its images and accepted proposal, without signing in."}{" "}
          Public work can show your username or display name, public acceptance count, votes in aggregate,
          Official status and any pinned public solution. The Pro Supporter badge is visible by default for active
          Pro and Official members. You can hide it in your account. Official status remains separate.
          Featuring a project labels it as sponsored.
        </p>
        <p>
          Private projects stay out of the feed and public completion counts. The requester, administrators,
          accepted solution author and active invitees can view them. Email invitations require a matching
          verified account.{" "}
          {config.restrictedBeta
            ? config.selfEnrollBeta
              ? "Owners can issue a one-use code without receiving an account lookup result. We check the address internally, store a keyed address identifier and code digest, and bind the code to a matching account ID at issue or first registration. Removal, deletion or a change of email retires that binding. The code expires after 72 hours. Accepting in Account discloses your verified email to the owner and creates an account-bound grant. A replacement code cancels a pending code for the same project and address."
              : "Private invitations require the invited email address. The result of an invitation can tell the requester whether an address is eligible. Older unrestricted links do not grant access."
            : "Anyone with a valid unrestricted share link can view the project without signing in. Keep these links private. The token travels in the URL and may appear in browser history or request logs."}{" "}
          Revoking a link does not remove copies someone has already saved.
        </p>
        <p>
          Before acceptance, a proposal and its discussion are visible to its author, the requester and administrators
          with project access. An accepted proposal and its discussion become visible to everyone who can view that project.
          Check links, comments and attachments before submitting. Switching a project to public changes its audience.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-slate-100">Google Sign-In and sessions</h2>
        <p>
          Google Sign-In is {google ? "enabled" : "disabled"} here. When you choose Google, the app requests{" "}
          <code>{GOOGLE_MINIMAL_AUTH_PARAMS.scope}</code> with <code>access_type={GOOGLE_MINIMAL_AUTH_PARAMS.access_type}</code>.
          It asks for no offline access or Google product permissions such as Gmail, Calendar or Drive.
          Google handles authentication and returns an identifier, email and verification status, and may provide
          your name and picture URL. Your name may appear on your posts when you have no username.
        </p>
        <p>
          The app uses the Google subject identifier to link your login, requires a verified email for Google sign-in,
          and uses email for account identification, workspace access rules and targeted invitations.
          Verified accounts can vote. The account link stores the provider, account identifiers, type and scope.
          The app processes OAuth tokens during sign-in and clears the access, refresh and ID token fields
          before it saves a new account link. This describes new writes only.
        </p>
        <p>
          Authentication uses cookies, including an HTTP-only session cookie.{" "}
          {config.authDevLogin
            ? "Local development login uses a JWT session. Only use fictional accounts in this mode."
            : "The app stores a session token, account ID and expiry in its database."}{" "}
          The session response can include your ID, name, email, image URL and session expiry.
          Signing out ends this browser session. You can also{" "}
          <a className="underline" href="https://myaccount.google.com/permissions" rel="noreferrer" target="_blank">
            manage Google access
          </a>. Neither action deletes your posts or account.
        </p>
      </section>

      <section className="space-y-2">
        <h2 className="text-lg font-semibold text-slate-100">What the app keeps</h2>
        <p>
          Database records include your profile, account roles and subscription details, projects and requirements,
          invitations and tokens, proposals, comments, votes, stars, service pledges, reports and moderation actions.
          Feed guide dismissal, badge choice, pinned solution and saved searches are tied to your account.
          Search terms and tags can appear in URLs. Authorized watchlist downloads include your email and details
          of starred projects you can still access, which may include private work.
        </p>
        <p>
          {config.imageUploadsEnabled
            ? "Uploaded files are stored on the server and served through project access checks."
            : "Image uploads are disabled here."}{" "}
          This site does not process payments or payouts.
          {config.restrictedBeta && process.env.NODE_ENV === "production"
            ? "For write limits, the database stores request times and a keyed hash of the action, account ID and network identifier. The latter can include an IP address when a trusted proxy is configured. Expired counters are removed on the next check for that action."
            : "Except for production AI requests, write limits use temporary in-process identifiers, which may include IP information depending on proxy configuration."}
        </p>
        <p>
          {config.restrictedBeta ? "The beta composer does not read or save tab drafts. Clear site data after using a shared device." : <>
          Before sending you to sign in, the composer saves draft text and settings in this tab’s{" "}
          <code>sessionStorage</code>. A draft can be restored in the same tab and is cleared after successful publication.
          It is not tied to an account. On shared devices close the tab or clear site data when you finish.
          </>}{" "}Theme preferences use <code>localStorage</code>.
        </p>
      </section>

      <section className="space-y-2" id="report">
        <h2 className="text-lg font-semibold">Reporting and account requests</h2>
        {config.restrictedBeta && <p>Enrollment requires you to confirm you are at least 18 and agree to use only non-sensitive content. The service records the time and version of this agreement.</p>}
        <p>Reports are linked to your account and go to workspace moderators. Read the <Link href="/moderation" className="underline">moderation policy</Link> before submitting a report.</p>
        <p>Contact your workspace administrator for details of this installation’s operator, data retention, access and deletion procedures. A watchlist download covers only that list.</p>
      </section>
      <footer className="flex justify-between gap-3">
        <Link className="underline" href="/signin">Sign In</Link>
        <Link className="underline" href="/">{config.appName} Feed</Link>
      </footer>
    </article>
  );
}
