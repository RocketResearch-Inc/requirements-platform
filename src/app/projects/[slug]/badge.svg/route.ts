import { NextResponse } from "next/server";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import { publicFeedWhere } from "@/lib/feed-selection";
import { renderProjectBadgeSvg } from "@/lib/readme-badge";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

/**
 * Dynamic, pure-SVG GitHub README badge for public, non-draft projects.
 * Strictly fails closed (404) for PRIVATE, DRAFT, hidden, or auth-gated specs.
 */
export async function GET(_request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();

  if (!canBrowsePublic(null, config)) {
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow, noarchive" } });
  }

  const project = await db.project
    .findFirst({
      where: { slug, ...publicFeedWhere },
      select: {
        status: true,
        requirements: { select: { id: true, priority: true } },
        acceptedSolution: {
          select: {
            responses: { select: { requirementItemId: true, status: true } },
          },
        },
      },
    })
    .catch(() => null);

  if (!project) {
    return new NextResponse(null, { status: 404, headers: { "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow, noarchive" } });
  }

  const mustIds = new Set(
    project.requirements.filter((r) => r.priority === "MUST_HAVE").map((r) => r.id),
  );
  const acceptedResponses = project.acceptedSolution?.responses ?? null;
  const acceptedMetMustCount = acceptedResponses
    ? acceptedResponses.filter((r) => r.status === "MET" && mustIds.has(r.requirementItemId)).length
    : null;
  const acceptedMetTotalCount = acceptedResponses
    ? acceptedResponses.filter((r) => r.status === "MET").length
    : null;

  const svg = renderProjectBadgeSvg({
    appName: config.appName,
    status: project.status,
    requirementCount: project.requirements.length,
    mustHaveCount: mustIds.size,
    acceptedMetMustCount,
    acceptedMetTotalCount,
  });

  return new NextResponse(svg, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
}
