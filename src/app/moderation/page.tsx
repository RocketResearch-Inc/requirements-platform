import Link from "next/link";

export default function ModerationPolicy() {
  return (
    <article className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold">Moderation policy</h1>
      <p>Report harassment, spam, deceptive or unsafe links, and exposure of personal or confidential information. Leave sensitive details out of your own posts and reports.</p>
      <section id="how-to-report" className="space-y-2">
        <h2 className="text-xl font-semibold">How to flag an item</h2>
        <p>Sign in, open the item, choose the flag control, select a reason and briefly explain the issue. Identify the location of the problem without copying harmful material, credentials or private links.</p>
        <p>Workspace administrators can see your account, report and the item in the review queue. A flag alone does not remove a post or suspend an account.</p>
      </section>
      <section id="contact">
        <h2 className="text-xl font-semibold">Other ways to report</h2>
        <p>Contact your workspace administrator directly if you cannot use the form or need follow-up. Include the report reference when available.</p>
      </section>
      <Link className="underline" href="/privacy">Privacy notice</Link>
    </article>
  );
}
