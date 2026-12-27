import type { Metadata } from "next";
import { getConfig } from "@/lib/config";
import type { FeedSearchParams } from "@/lib/feed-query";
import { ExploreFeed } from "@/components/ExploreFeed";

export function generateMetadata(): Metadata {
  const config = getConfig();
  return {
    alternates: { canonical: "/" },
    openGraph: {
      url: config.appUrl.replace(/\/+$/, "") || "/",
      images: [{ url: "/og-card.png", width: 1200, height: 630, alt: config.appName }],
    },
    twitter: {
      card: "summary_large_image",
      images: ["/og-card.png"],
    },
  };
}

interface HomePageProps {
  searchParams: Promise<FeedSearchParams>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  return <ExploreFeed searchParams={searchParams} basePath="/" />;
}
