import type { Metadata } from "next";
import { getConfig } from "@/lib/config";
import type { FeedSearchParams } from "@/lib/feed-query";
import { ExploreFeed } from "@/components/ExploreFeed";

export function generateMetadata(): Metadata {
  const config = getConfig();
  const title = `Explore Requirements — ${config.appName}`;
  const description = `Browse, search, and vote on public project requirements on ${config.appName}.`;
  return {
    title,
    description,
    alternates: { canonical: "/explore" },
    openGraph: {
      title,
      description,
      url: "/explore",
      images: [{ url: "/og-card.png", width: 1200, height: 630, alt: config.appName }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: ["/og-card.png"],
    },
  };
}

interface ExplorePageProps {
  searchParams: Promise<FeedSearchParams>;
}

export default async function ExplorePage({ searchParams }: ExplorePageProps) {
  return <ExploreFeed searchParams={searchParams} basePath="/explore" />;
}
