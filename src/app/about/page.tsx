import Link from "next/link";
import { getConfig } from "@/lib/config";

export default function AboutPage() {
  const config = getConfig();
  return (
    <article className="mx-auto max-w-2xl space-y-6 py-12">
      <h1 className="text-4xl font-bold">About {config.appName}</h1>
      <p>Describe a need, break it into requirements and compare solutions. Members can vote on public projects,
        discuss proposals and invite people to private projects.</p>
      {config.selfEnrollBeta && (
        <p>The beta is for adults aged 18 and over. Sign in with a verified Google, GitHub, or email account.
          Signing in can create a profile and a session before you decide to join.
          Anyone who joins can see public projects. Keep sensitive information out of all projects.</p>
      )}
      <nav aria-label="Service information" className="flex flex-wrap gap-5 underline">
        <Link href="/privacy">Privacy</Link><Link href="/terms">Terms</Link>
        <Link href="/moderation">Moderation</Link><Link href="/signin">Sign in</Link>
      </nav>
    </article>
  );
}
