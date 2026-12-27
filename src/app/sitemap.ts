import type { MetadataRoute } from "next";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { publicFeedWhere } from "@/lib/feed-selection";

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const config = getConfig();
  if (
    config.allowReadOnlyPreview ||
    config.requireAuthToBrowse ||
    (config.restrictedBeta && !config.selfEnrollBeta)
  ) {
    return [];
  }

  const base = config.appUrl.replace(/\/+$/, "");
  const entries: MetadataRoute.Sitemap = [
    { url: `${base}/`, changeFrequency: "daily", priority: 1 },
    { url: `${base}/explore`, changeFrequency: "daily", priority: 0.9 },
    { url: `${base}/about`, changeFrequency: "monthly", priority: 0.6 },
    { url: `${base}/privacy`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/terms`, changeFrequency: "monthly", priority: 0.4 },
    { url: `${base}/moderation`, changeFrequency: "monthly", priority: 0.4 },
  ];

  const [projects, members] = await Promise.all([
    db.project
      .findMany({
        where: publicFeedWhere,
        orderBy: { updatedAt: "desc" },
        take: 500,
        select: { slug: true, updatedAt: true },
      })
      .catch(() => []),
    db.user
      .findMany({
        where: {
          username: { not: null },
          betaRemoval: null,
          OR: [
            { projects: { some: publicFeedWhere } },
            { solutions: { some: { status: "ACCEPTED", project: { visibility: "PUBLIC", status: "ACCEPTED" } } } },
          ],
        },
        orderBy: { updatedAt: "desc" },
        take: 250,
        select: { username: true, updatedAt: true },
      })
      .catch(() => []),
  ]);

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
