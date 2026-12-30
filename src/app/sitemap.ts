import type { MetadataRoute } from "next";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { isPublicDiscoveryEnabled } from "@/lib/discovery";
import { publicFeedWhere, publicPortfolioWhere } from "@/lib/feed-selection";
import { selectQualifiedTopics } from "@/lib/topics";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const config = getConfig();
  if (!isPublicDiscoveryEnabled(config)) {
    return [];
  }

  const base = config.appUrl.replace(/\/+$/, "");
  const entries: MetadataRoute.Sitemap = [
    { url: `${base}/`, changeFrequency: "daily", priority: 1 },
    { url: `${base}/explore`, changeFrequency: "daily", priority: 0.9 },
    { url: `${base}/post-an-idea`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${base}/ai-coding-specs`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${base}/spec-builder`, changeFrequency: "weekly", priority: 0.8 },
    { url: `${base}/about`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/privacy`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/terms`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/moderation`, changeFrequency: "monthly", priority: 0.4 },
  ];

  const projects = await db.project
    .findMany({
      where: publicFeedWhere,
      orderBy: { updatedAt: "desc" },
      take: 500,
      select: { slug: true, status: true, tags: true, voteCount: true, updatedAt: true },
    })
    .catch(() => []);

  const qualifiedTopics = selectQualifiedTopics(projects, config.appName);
  for (const topic of qualifiedTopics) {
    entries.push({
      url: `${base}/topics/${encodeURIComponent(topic.slug)}`,
      lastModified: topic.latestUpdatedAt,
      changeFrequency: "weekly",
      priority: 0.65,
    });
  }

  const members = await db.user
    .findMany({
      where: {
        username: { not: null },
        ...publicPortfolioWhere,
      },
      orderBy: { updatedAt: "desc" },
      take: 250,
      select: { username: true, updatedAt: true },
    })
    .catch(() => []);

  for (const project of projects) {
    entries.push({
      url: `${base}/projects/${encodeURIComponent(project.slug)}`,
      lastModified: project.updatedAt,
      changeFrequency: "weekly",
      priority: 0.7,
    });
  }

  for (const member of members) {
    if (!member.username) continue;
    entries.push({
      url: `${base}/u/${encodeURIComponent(member.username)}`,
      lastModified: member.updatedAt,
      changeFrequency: "weekly",
      priority: 0.5,
    });
  }

  return entries;
}
