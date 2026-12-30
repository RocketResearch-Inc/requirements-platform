import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, CheckCircle2, Lock, Sparkles, Vote } from "lucide-react";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { isPublicDiscoveryEnabled } from "@/lib/discovery";
import { canBrowsePublic } from "@/lib/entitlements";
import { publicFeedWhere } from "@/lib/feed-selection";
import { serializeJsonLd } from "@/lib/json-ld";

export const dynamic = "force-dynamic";

export function generateMetadata(): Metadata {
  const config = getConfig();
  const title = `Post a Software Idea & Publish Clear Requirements — ${config.appName}`;
  const description = `Have an idea for an app or tool you wish existed? Learn how to turn a problem into structured software requirements on ${config.appName}, collect community votes, and compare working solutions—no coding required.`;
  const indexable = isPublicDiscoveryEnabled(config);
  return {
    title,
    description,
    ...(indexable
      ? {
          alternates: { canonical: "/post-an-idea" },
          openGraph: {
            type: "article",
            title,
            description,
            url: "/post-an-idea",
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

export default async function PostAnIdeaPage() {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(user, config)) {
    redirect("/signin?returnTo=/post-an-idea");
  }

  const publicProjects = await db.project
    .findMany({
      where: publicFeedWhere,
      orderBy: [{ voteCount: "desc" }, { createdAt: "desc" }],
      take: 12,
      select: {
        slug: true,
        title: true,
        description: true,
        status: true,
        voteCount: true,
        tags: true,
        _count: { select: { requirements: true, solutions: true } },
      },
    })
    .catch(() => []);

  const openSpecs = publicProjects
    .filter((p) => p.status === "OPEN" || p.status === "EVALUATING")
    .slice(0, 4);
  const shippedSpecs = publicProjects.filter((p) => p.status === "ACCEPTED").slice(0, 3);

  const origin = config.appUrl.replace(/\/+$/, "");
  const jsonLd =
    isPublicDiscoveryEnabled(config) && /^https?:\/\//.test(origin)
      ? serializeJsonLd({
          "@context": "https://schema.org",
          "@type": "HowTo",
          name: `How to post a software idea as structured requirements on ${config.appName}`,
          description:
            "Turn an app or tool idea into clear Must-Have requirements, gather community votes, and review proposed solutions without writing code.",
          url: `${origin}/post-an-idea`,
          step: [
            {
              "@type": "HowToStep",
              name: "Describe the real-world problem",
              text: "Explain who faces the problem, what breaks in existing tools, and any key constraints like privacy or offline support.",
            },
            {
              "@type": "HowToStep",
              name: "List Must-Have and Nice-to-Have criteria",
              text: "Break the idea into 3–8 concrete requirements and define what a working deliverable looks like.",
            },
            {
              "@type": "HowToStep",
              name: "Publish public or invite-only private",
              text: "Publish publicly for community voting and feedback, or keep the spec private and invite specific builders directly.",
            },
            {
              "@type": "HowToStep",
              name: "Answer clarifying questions and compare solutions",
              text: "Review builder proposals mapped line-by-line against every requirement and accept the deliverable that actually meets your criteria.",
            },
          ],
        })
      : null;

  return (
    <article className="mx-auto max-w-4xl space-y-8">
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      )}

      <header className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6 sm:p-8">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-sky-400/10 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-sky-300">
          <Sparkles size={12} aria-hidden="true" />
          For Idea Owners &amp; Requesters
        </span>
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-100 sm:text-4xl">
          Where can you post a software idea you want someone to build?
        </h1>
        <p className="text-base leading-relaxed text-slate-300">
          <strong className="text-slate-100">{config.appName}</strong> is a free platform where you can turn a
          software or app idea into structured requirements, let the community vote on shared needs, and
          compare working solutions from developers. <strong className="text-slate-100">You don&apos;t need to know how to code</strong> to write a great specification.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Link
            href="/spec-builder"
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2.5 text-xs font-bold text-slate-950"
          >
            Draft in Free Spec Builder
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
          <Link
            href="/projects/new"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
          >
            Post Requirements Now
          </Link>
          <Link
            href="/explore"
            className="text-xs font-semibold text-sky-300 hover:underline"
          >
            Browse live specs →
          </Link>
        </div>
      </header>

      <section className="space-y-4">
        <h2 className="text-xl font-bold text-slate-100">
          What makes developers actually want to build an idea?
        </h2>
        <p className="text-sm leading-relaxed text-slate-400">
          In general forums, good ideas get buried because a two-sentence wish doesn&apos;t tell a builder what
          &ldquo;done&rdquo; looks like. {config.appName} structures every request around four concrete pieces:
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-[#111725] p-5 space-y-1.5">
            <h3 className="text-sm font-bold text-slate-100">1. The real-world friction</h3>
            <p className="text-xs leading-relaxed text-slate-400">
              Describe who hits the problem, what fails in existing tools, and any hard constraints (like working
              offline, running locally, or avoiding paid subscriptions).
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111725] p-5 space-y-1.5">
            <h3 className="text-sm font-bold text-slate-100">2. Must-Have vs. Nice-to-Have checklist</h3>
            <p className="text-xs leading-relaxed text-slate-400">
              Itemize 3–8 testable criteria (<code className="font-mono text-sky-300">REQ-1</code>,{" "}
              <code className="font-mono text-sky-300">REQ-2</code>, …). Builders map their solution directly to
              each item so you can see exactly what is met or partial.
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111725] p-5 space-y-1.5">
            <h3 className="text-sm font-bold text-slate-100">3. Desired deliverable</h3>
            <p className="text-xs leading-relaxed text-slate-400">
              Be explicit about what form the solution should take: a live web app, a browser extension, a desktop
              utility, an open-source CLI, or a self-hostable container.
            </p>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#111725] p-5 space-y-1.5">
            <h3 className="text-sm font-bold text-slate-100">4. Clarifying Q&amp;A &amp; community votes</h3>
            <p className="text-xs leading-relaxed text-slate-400">
              Members upvote public specs to surface shared demand and ask clarifying scope questions before
              writing code.
            </p>
          </div>
        </div>
      </section>

      <section className="grid gap-4 rounded-2xl border border-slate-800 bg-[#111725] p-6 md:grid-cols-2">
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
            <Vote size={14} aria-hidden="true" />
            Public vs. Private Specs
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            <strong className="text-slate-200">Public specs</strong> are visible to everyone and benefit from
            community voting, search discovery, and open solution proposals.{" "}
            <strong className="text-slate-200">Private specs</strong> are included for all account holders: they
            return 404 to strangers and let you invite specific collaborators directly by email or @username.
          </p>
        </div>
        <div className="space-y-2">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-amber-300">
            <Lock size={14} aria-hidden="true" />
            Honest Expectations &amp; Privacy
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Posting an idea on {config.appName} <strong className="text-slate-200">does not guarantee</strong> a
            developer will implement it, and anything posted publicly can be read by anyone. Keep confidential
            credentials, private customer data, and sensitive IP out of posts and attachments.
          </p>
        </div>
      </section>

      {shippedSpecs.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-slate-100">
              Real Examples: Specs That Became Working Software
            </h2>
            <Link href="/explore?status=accepted" className="text-xs font-semibold text-emerald-300 hover:underline">
              View all accepted →
            </Link>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {shippedSpecs.map((spec) => (
              <Link
                key={spec.slug}
                href={`/projects/${encodeURIComponent(spec.slug)}`}
                className="group space-y-2 rounded-xl border border-emerald-400/25 bg-[#111725] p-4 transition hover:border-emerald-400/55"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-bold text-slate-100 group-hover:text-sky-300">
                    {spec.title}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
                    <CheckCircle2 size={10} aria-hidden="true" />
                    ACCEPTED
                  </span>
                </div>
                <p className="line-clamp-2 text-xs text-slate-400">{spec.description}</p>
                <div className="font-mono text-[11px] text-slate-500">
                  {spec._count.requirements} {spec._count.requirements === 1 ? "req" : "reqs"} ·{" "}
                  {spec._count.solutions} {spec._count.solutions === 1 ? "solution" : "solutions"}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {openSpecs.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-lg font-bold text-slate-100">Open Specs Looking for Solutions</h2>
            <Link href="/explore?status=open" className="text-xs font-semibold text-sky-300 hover:underline">
              Explore all open specs →
            </Link>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {openSpecs.map((spec) => (
              <Link
                key={spec.slug}
                href={`/projects/${encodeURIComponent(spec.slug)}`}
                className="group space-y-2 rounded-xl border border-slate-800 bg-[#111725] p-4 transition hover:border-sky-400/45"
              >
                <div className="text-sm font-bold text-slate-100 group-hover:text-sky-300">
                  {spec.title}
                </div>
                <p className="line-clamp-2 text-xs text-slate-400">{spec.description}</p>
                <div className="font-mono text-[11px] text-slate-500">
                  ▲ {spec.voteCount} · {spec._count.requirements}{" "}
                  {spec._count.requirements === 1 ? "req" : "reqs"}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </article>
  );
}
