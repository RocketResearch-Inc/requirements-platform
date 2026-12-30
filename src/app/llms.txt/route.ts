import { NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { buildLlmsTxt, isPublicDiscoveryEnabled } from "@/lib/discovery";
import { publicFeedWhere } from "@/lib/feed-selection";
import { site } from "@/lib/site";
import { selectQualifiedTopics } from "@/lib/topics";

export const dynamic = "force-dynamic";

export async function GET() {
  const config = getConfig();
  if (!isPublicDiscoveryEnabled(config)) {
    return new NextResponse("Not found\n", {
      status: 404,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "private, no-store, max-age=0",
        "X-Robots-Tag": "noindex, nofollow, noarchive",
      },
    });
  }

  const projects = await db.project
    .findMany({
      where: publicFeedWhere,
      orderBy: [{ voteCount: "desc" }, { updatedAt: "desc" }],
      take: 200,
      select: {
        slug: true,
        title: true,
        status: true,
        tags: true,
        voteCount: true,
        updatedAt: true,
        _count: { select: { requirements: true, solutions: true } },
      },
    })
    .catch(() => []);

  const qualifiedTopics = selectQualifiedTopics(
    projects.map((p) => ({
      slug: p.slug,
      status: p.status,
      tags: p.tags,
      voteCount: p.voteCount,
      updatedAt: p.updatedAt,
      solutionCount: p._count.solutions,
    })),
    config.appName,
  );

  const body = buildLlmsTxt({
    appName: config.appName,
    appUrl: config.appUrl,
    description: site.description,
    openSourceRepoUrl: "https://github.com/RocketResearch-Inc/requirements-platform",
    qualifiedTopics,
    recentProjects: projects.slice(0, 12).map((p) => ({
      slug: p.slug,
      title: p.title,
      status: p.status,
      requirementCount: p._count.requirements,
      voteCount: p.voteCount,
    })),
  });

  return new NextResponse(body, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "private, no-store, max-age=0",
    },
  });
}
