import type { FeedSearchParams } from "@/lib/feed-query";
import { ExploreFeed } from "@/components/ExploreFeed";

interface HomePageProps {
  searchParams: Promise<FeedSearchParams>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  return <ExploreFeed searchParams={searchParams} basePath="/" />;
}
