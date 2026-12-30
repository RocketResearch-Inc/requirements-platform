import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowRight, CheckCircle2, Tag } from "lucide-react";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { isPublicDiscoveryEnabled } from "@/lib/discovery";
import { canBrowsePublic } from "@/lib/entitlements";
import { publicFeedWhere } from "@/lib/feed-selection";
import { buildTopicCollectionJsonLd, serializeJsonLd } from "@/lib/json-ld";
import {
  TOPIC_MIN_PUBLIC_SPECS,
  describeTopic,
  normalizeTopicSlug,
} from "@/lib/topics";

export const dynamic = "force-dynamic";

interface TopicPageProps {
  params: Promise<{ tag: string }>;
}

export async function generateMetadata({ params }: TopicPageProps): Promise<Metadata> {
  const { tag } = await params;
  const config = getConfig();
  const normalized = normalizeTopicSlug(tag);
  if (!normalized) {
    return {
      title: `Topic — ${config.appName}`,
      robots: { index: false, follow: false },
    };
  }

  const count = await db.project
    .count({
      where: {
        ...publicFeedWhere,
        tags: { has: normalized },
      },
    })
    .catch(() => 0);

  const meta = describeTopic(normalized, config.appName);
  const title = `${meta.label} Software Requirements & Specs — ${config.appName}`;
  const isQualified = isPublicDiscoveryEnabled(config) && count >= TOPIC_MIN_PUBLIC_SPECS;
  const canonicalPath = `/topics/${encodeURIComponent(normalized)}`;

  return {
    title,
    description: meta.description,
    ...(isQualified
      ? {
          alternates: { canonical: canonicalPath },
          openGraph: {
            type: "website",
            title,
            description: meta.description,
            url: canonicalPath,
            images: [{ url: "/og-card.png", width: 1200, height: 630, alt: title }],
          },
          twitter: {
            card: "summary_large_image",
            title,
            description: meta.description,
            images: ["/og-card.png"],
          },
        }
      : { robots: { index: false, follow: true } }),
  };
}

export default async function TopicHubPage({ params }: TopicPageProps) {
  const { tag } = await params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const normalized = normalizeTopicSlug(tag);
  if (!normalized) {
    notFound();
  }

  if (!canBrowsePublic(user, config)) {
    redirect(`/signin?returnTo=${encodeURIComponent(`/topics/${encodeURIComponent(normalized)}`)}`);
  }

  const projects = await db.project
    .findMany({
      where: {
        ...publicFeedWhere,
        tags: { has: normalized },
      },
      orderBy: [{ voteCount: "desc" }, { updatedAt: "desc" }],
      take: 60,
      select: {
        slug: true,
        title: true,
        description: true,
        status: true,
        voteCount: true,
        tags: true,
        updatedAt: true,
        _count: { select: { requirements: true, solutions: true } },
      },
    })
    .catch(() => []);

  if (projects.length === 0) {
    notFound();
  }

  const meta = describeTopic(normalized, config.appName);
  const openSpecs = projects.filter((p) => p.status === "OPEN" || p.status === "EVALUATING");
  const acceptedSpecs = projects.filter((p) => p.status === "ACCEPTED");
  const totalVotes = projects.reduce((sum, p) => sum + p.voteCount, 0);
  const totalSolutions = projects.reduce((sum, p) => sum + p._count.solutions, 0);

  const coTagCounts = new Map<string, number>();
  for (const p of projects) {
    for (const rawTag of p.tags) {
      const other = normalizeTopicSlug(rawTag);
      if (!other || other === normalized) continue;
      coTagCounts.set(other, (coTagCounts.get(other) ?? 0) + 1);
    }
  }
  const relatedTags = Array.from(coTagCounts.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([slug]) => slug);

  const isQualified =
    isPublicDiscoveryEnabled(config) && projects.length >= TOPIC_MIN_PUBLIC_SPECS;
  const origin = config.appUrl.replace(/\/+$/, "");
  const jsonLd =
    isQualified && /^https?:\/\//.test(origin)
      ? serializeJsonLd(
          buildTopicCollectionJsonLd({
            appUrl: origin,
            appName: config.appName,
            slug: normalized,
            label: meta.label,
            description: meta.description,
            items: projects.slice(0, 20).map((p) => ({ slug: p.slug, title: p.title })),
          }),
        )
      : null;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {jsonLd && (
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      )}

      <nav aria-label="Breadcrumb" className="text-xs text-slate-400">
        <Link href="/explore" className="hover:text-sky-300 hover:underline">
          ← Back to Explore
        </Link>
        <span className="mx-2 text-slate-600">/</span>
        <span className="font-mono text-slate-300">#{normalized}</span>
      </nav>

      <header className="space-y-4 rounded-2xl border border-slate-800 bg-[#111725] p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/35 bg-sky-400/10 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-sky-300">
            <Tag size={11} aria-hidden="true" />#{normalized}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href={`/explore?tag=${encodeURIComponent(normalized)}`}
              className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-sky-400/40"
            >
              Filter in Feed
            </Link>
            <Link
              href="/projects/new"
              className="inline-flex items-center gap-1 rounded-lg bg-gradient-to-r from-sky-400 to-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950"
            >
              Post a {meta.label} Spec
              <ArrowRight size={12} aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className="space-y-2">
          <h1 className="text-3xl font-extrabold tracking-tight text-slate-100">
            {meta.label} Software Requirements
          </h1>
          <p className="max-w-3xl text-sm leading-relaxed text-slate-400">{meta.description}</p>
        </div>

        <dl className="grid grid-cols-2 gap-3 border-t border-slate-800/80 pt-4 text-xs sm:grid-cols-4">
          <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3">
            <dt className="font-mono text-[10px] uppercase text-slate-500">Public Specs</dt>
            <dd className="mt-0.5 text-lg font-bold text-slate-100">{projects.length}</dd>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3">
            <dt className="font-mono text-[10px] uppercase text-slate-500">Open / Review</dt>
            <dd className="mt-0.5 text-lg font-bold text-sky-300">{openSpecs.length}</dd>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3">
            <dt className="font-mono text-[10px] uppercase text-slate-500">Accepted Solutions</dt>
            <dd className="mt-0.5 text-lg font-bold text-emerald-300">{acceptedSpecs.length}</dd>
          </div>
          <div className="rounded-xl border border-slate-800 bg-[#0d111a] p-3">
            <dt className="font-mono text-[10px] uppercase text-slate-500">Votes / Solutions</dt>
            <dd className="mt-0.5 text-lg font-bold text-slate-100">
              {totalVotes} / {totalSolutions}
            </dd>
          </div>
        </dl>
      </header>

      {openSpecs.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-bold text-slate-100">
            Open {meta.label} Specifications ({openSpecs.length})
          </h2>
          <div className="grid gap-3 md:grid-cols-2">
            {openSpecs.map((spec) => (
              <Link
                key={spec.slug}
                href={`/projects/${encodeURIComponent(spec.slug)}`}
                className="group space-y-2 rounded-xl border border-slate-800 bg-[#111725] p-4 transition hover:border-sky-400/45"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-bold text-slate-100 group-hover:text-sky-300">
                    {spec.title}
                  </span>
                  <span className="shrink-0 rounded-full border border-sky-400/35 bg-sky-400/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-300">
                    {spec.status}
                  </span>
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
        </section>
      )}

      {acceptedSpecs.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-lg font-bold text-slate-100">
            Shipped &amp; Accepted {meta.label} Solutions ({acceptedSpecs.length})
          </h2>
          <div className="grid gap-3 md:grid-cols-2">
            {acceptedSpecs.map((spec) => (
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
                  ▲ {spec.voteCount} · {spec._count.requirements}{" "}
                  {spec._count.requirements === 1 ? "req" : "reqs"} · {spec._count.solutions}{" "}
                  {spec._count.solutions === 1 ? "solution" : "solutions"}
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {relatedTags.length > 0 && (
        <section className="space-y-2.5 rounded-2xl border border-slate-800 bg-[#111725] p-5">
          <h2 className="font-mono text-xs font-semibold uppercase tracking-wider text-slate-400">
            Related Topics
          </h2>
          <div className="flex flex-wrap gap-2">
            {relatedTags.map((rel) => (
              <Link
                key={rel}
                href={`/explore?tag=${encodeURIComponent(rel)}`}
                className="rounded-full border border-slate-700 bg-slate-900 px-3 py-1 font-mono text-xs text-slate-300 hover:border-sky-400/50 hover:text-sky-200"
              >
                #{rel}
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
