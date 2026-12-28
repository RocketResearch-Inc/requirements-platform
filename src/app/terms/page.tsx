import type { Metadata } from "next";
import Link from "next/link";
import { getConfig } from "@/lib/config";
import { BETA_TERMS_VERSION, isBetaTermsApproved } from "@/lib/beta-terms";

export function generateMetadata(): Metadata {
  const config = getConfig();
  const title = `Terms — ${config.appName}`;
  const description = `Terms of use and participation rules on ${config.appName}.`;
  const ogImage = new URL("/og-card.png", config.appUrl).toString();
  return {
    title,
    description,
    openGraph: {
      title,
      description,
      url: "/terms",
      images: [{ url: ogImage, alt: config.appName }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImage],
    },
  };
}

export default function TermsPage() {
  const config = getConfig();
  const approved = config.selfEnrollBeta && isBetaTermsApproved();
  return (
    <article className="mx-auto max-w-2xl space-y-5 py-12">
      <h1 className="text-4xl font-bold">{config.appName} terms</h1>
      {config.selfEnrollBeta ? <>
        <p>{approved ? "Beta terms" : "Draft for review. Enrollment is closed."} · {BETA_TERMS_VERSION}</p>
        <h2 className="text-xl font-semibold">Taking part</h2>
        <p>You must be at least 18 and use your own verified account (Google, GitHub, or verified email). Protect your account.
          Do not share credentials, sensitive records, confidential documents or another person’s private information.
          These rules apply to private projects, uploaded images and links too.</p>
        <p>Post only material you have permission to share. Do not harass, threaten, impersonate,
          exploit, send spam or scams, manipulate votes or try to circumvent access controls.</p>
        <h2 className="text-xl font-semibold">Your work</h2>
        <p>You retain your rights and permit the operator to store, display, transmit and back up your
          contributions to run and moderate the service. Project material is not automatically licensed
          under the software license. Agree separately on use of another member’s work.</p>
        <p>Members can view public projects. Administrators and authorized collaborators can access
          private work. Accepting a proposal opens its discussion to everyone with project access and can
          give its author continuing access. A change in visibility can expand the audience.</p>
        <p>Votes and acceptance do not guarantee delivery or payment. Optional Pro Membership subscriptions
          are billed securely via Stripe and can be managed or cancelled anytime in the Stripe Customer Portal;
          core participation and equal 1-account = 1-vote ranking remain free. Paid project rewards and
          payouts are not handled on this beta. Service pledges are coordinated directly by participants.</p>
        <h2 className="text-xl font-semibold">Help and account requests</h2>
        <p>Use Report to flag a concern. The operator may review reports and related private material
          and restrict access. For review, access or deletion requests use the contact in the privacy notice.
          Signing out alone does not delete an account. Features or availability may change during the beta.</p>
      </> : <p>Contact the operator of this installation for the terms that apply to your workspace.</p>}
      <nav className="flex gap-4 underline"><Link href="/about">About</Link><Link href="/privacy">Privacy</Link>
        <Link href="/moderation">Moderation</Link></nav>
    </article>
  );
}
