import type { FeedSearchParams } from "@/lib/feed-query";
import { ExploreFeed } from "@/components/ExploreFeed";

interface ExplorePageProps {
  searchParams: Promise<FeedSearchParams>;
}

export default async function ExplorePage({ searchParams }: ExplorePageProps) {
  return <ExploreFeed searchParams={searchParams} basePath="/explore" />;
}
