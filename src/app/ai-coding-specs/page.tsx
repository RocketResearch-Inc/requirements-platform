import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight, Code2, FileJson, ShieldCheck, Terminal } from "lucide-react";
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
  const title = `AI Coding Agent Specs for Claude Code & Codex — ${config.appName}`;
  const description = `Find real-world software specifications formatted for Claude Code, Codex, and human builders. Export REQ-1 Markdown or getreqs.spec.v1 JSON, review safe --dry-run acceptance harnesses, and earn live README coverage badges.`;
  const indexable = isPublicDiscoveryEnabled(config);
  return {
    title,
    description,
    ...(indexable
      ? {
          alternates: { canonical: "/ai-coding-specs" },
          openGraph: {
            type: "article",
            title,
            description,
            url: "/ai-coding-specs",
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

export default async function AiCodingSpecsPage() {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(user, config)) {
    redirect("/signin?returnTo=/ai-coding-specs");
  }

  const publicProjects = await db.project
    .findMany({
      where: publicFeedWhere,
      orderBy: [{ voteCount: "desc" }, { updatedAt: "desc" }],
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
    .slice(0, 6);
  const featuredExample = openSpecs[0] ?? publicProjects[0] ?? null;

  const origin = config.appUrl.replace(/\/+$/, "");
  const jsonLd =
    isPublicDiscoveryEnabled(config) && /^https?:\/\//.test(origin)
      ? serializeJsonLd({
          "@context": "https://schema.org",
          "@type": "TechArticle",
          headline: `Structured Software Specifications for Claude Code, Codex, and Human Builders`,
          description:
            "How portable REQ-1 Markdown and JSON specifications, safe --dry-run acceptance harnesses, and requirement coverage matrices improve AI-assisted software builds.",
          url: `${origin}/ai-coding-specs`,
          publisher: { "@type": "Organization", name: config.appName, url: origin },
        })
      : null;

  return (
    <article className="mx-auto max-w-4xl space-y-8">
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      )}

      <header className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6 sm:p-8">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-400/10 px-3 py-1 font-mono text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
          <Terminal size={12} aria-hidden="true" />
          For Builders &amp; AI Coding Agents
        </span>
        <h1 className="text-3xl font-extrabold tracking-tight text-slate-100 sm:text-4xl">
          Find real-world specs built for Claude Code, Codex, and human engineers
        </h1>
        <p className="text-base leading-relaxed text-slate-300">
          AI coding tools made implementation fast—which makes unambiguous requirements and real-world problems the
          hard part. Every public specification on <strong className="text-slate-100">{config.appName}</strong>{" "}
          exports in one click as structured Markdown, machine-readable{" "}
          <code className="font-mono text-sky-300">getreqs.spec.v1</code> JSON, and a safe local acceptance harness.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Link
            href="/explore?status=open"
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-4 py-2.5 text-xs font-bold text-slate-950"
          >
            Browse Open Specs
            <ArrowRight size={14} aria-hidden="true" />
          </Link>
          <Link
            href="/spec-builder"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-4 py-2.5 text-xs font-semibold text-slate-100 hover:border-sky-400/50"
          >
            Open Free Spec Builder
          </Link>
        </div>
      </header>

      <section className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2 rounded-xl border border-slate-800 bg-[#111725] p-5">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-sky-300">
            <FileJson size={14} aria-hidden="true" />
            Portable REQ-1 Contract
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Copy any spec as clean Markdown or fetch{" "}
            <code className="font-mono text-slate-300">/api/projects/&lt;slug&gt;/spec</code> to feed exact{" "}
            <code className="font-mono text-slate-300">REQ-1</code>,{" "}
            <code className="font-mono text-slate-300">REQ-2</code> Must-Have and Nice-to-Have IDs straight into
            your coding session.
          </p>
        </div>

        <div className="space-y-2 rounded-xl border border-slate-800 bg-[#111725] p-5">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-emerald-300">
            <ShieldCheck size={14} aria-hidden="true" />
            Safe --dry-run Acceptance Harness
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Download <code className="font-mono text-slate-300">verify-&lt;slug&gt;.mjs</code> to review
            requester-supplied checks safely in <code className="font-mono text-slate-300">--dry-run</code> mode
            before running in a disposable environment and emitting{" "}
            <code className="font-mono text-slate-300">getreqs-coverage.json</code> for 1-click proposal import.
          </p>
        </div>

        <div className="space-y-2 rounded-xl border border-slate-800 bg-[#111725] p-5">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-sky-300">
            <Code2 size={14} aria-hidden="true" />
            Signal Intent &amp; Remix Specs
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Use non-exclusive <strong className="text-slate-200">Building Now</strong> signals to coordinate with
            other builders, ask clarifying scope questions directly on the spec, or click{" "}
            <strong className="text-slate-200">Remix Spec</strong> to fork an existing specification into a new
            variant.
          </p>
        </div>

        <div className="space-y-2 rounded-xl border border-slate-800 bg-[#111725] p-5">
          <div className="inline-flex items-center gap-1.5 font-mono text-xs font-semibold text-emerald-300">
            <Terminal size={14} aria-hidden="true" />
            Public Portfolios &amp; Live README Badges
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            Accepted public solutions appear on your <code className="font-mono text-slate-300">/u/[username]</code>{" "}
            portfolio and unlock a live SVG badge (
            <code className="font-mono text-slate-300">/projects/&lt;slug&gt;/badge.svg</code>) you can embed in
            your GitHub README.
          </p>
        </div>
      </section>

      {featuredExample && (
        <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111725] p-6">
          <div className="font-mono text-xs font-semibold uppercase tracking-wider text-sky-300">
            Live Spec Example
          </div>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <Link
                href={`/projects/${encodeURIComponent(featuredExample.slug)}`}
                className="text-base font-bold text-slate-100 hover:text-sky-300"
              >
                {featuredExample.title}
              </Link>
              <p className="max-w-2xl text-xs leading-relaxed text-slate-400">
                {featuredExample.description}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Link
                href={`/projects/${encodeURIComponent(featuredExample.slug)}`}
                className="rounded-lg border border-sky-400/40 bg-sky-400/10 px-3 py-1.5 font-semibold text-sky-200 hover:bg-sky-400/20"
              >
                Inspect Spec
              </Link>
              <a
                href={`/api/projects/${encodeURIComponent(featuredExample.slug)}/spec`}
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 font-mono text-[11px] text-slate-300 hover:border-sky-400/40"
              >
                .spec.json
              </a>
            </div>
          </div>
        </section>
      )}

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-slate-100">
            {openSpecs.length > 0 ? "Open Specs Ready to Build" : "Explore Public Specifications"}
          </h2>
          <Link href="/explore" className="text-xs font-semibold text-sky-300 hover:underline">
            View full directory →
          </Link>
        </div>
        {openSpecs.length > 0 ? (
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
                  {spec._count.requirements === 1 ? "req" : "reqs"} · {spec._count.solutions}{" "}
                  {spec._count.solutions === 1 ? "solution" : "solutions"}
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="rounded-xl border border-slate-800 bg-[#111725] p-5 text-xs text-slate-400">
            Browse accepted showcase specs in{" "}
            <Link href="/explore" className="text-sky-300 hover:underline">
              Explore
            </Link>{" "}
            or draft your own spec in the{" "}
            <Link href="/spec-builder" className="text-sky-300 hover:underline">
              Free Spec Builder
            </Link>
            .
          </div>
        )}
      </section>
    </article>
  );
}
