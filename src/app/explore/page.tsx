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
    },
  };
}

interface ExplorePageProps {
  searchParams: Promise<FeedSearchParams>;
}

export default async function ExplorePage({ searchParams }: ExplorePageProps) {
  return <ExploreFeed searchParams={searchParams} basePath="/explore" />;
}
