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
  ];

  const projects = await db.project
    .findMany({
      where: publicFeedWhere,
      orderBy: { updatedAt: "desc" },
      take: 500,
      select: { slug: true, updatedAt: true },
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

  return entries;
}
