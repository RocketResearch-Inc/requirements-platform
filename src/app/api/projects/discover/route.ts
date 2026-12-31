import { NextResponse, type NextRequest } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { readBoundedJsonBody } from "@/lib/request-body";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import {
  extractDiscoveryTerms,
  matchInternalDiscoveryProjects,
} from "@/lib/existing-solutions";
import { publicFeedWhere } from "@/lib/feed-selection";
import { parseTagsInput } from "@/lib/validation";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
};

/**
 * Read-only internal search over PUBLIC non-draft projects and accepted
 * solutions to help users check whether an existing GetReqs spec or accepted
 * solution already covers their need before publishing a duplicate.
 *
 * Strictly filtered by `publicFeedWhere` — never queries or discloses PRIVATE
 * or DRAFT projects.
 */
export async function GET(request: NextRequest) {
  return search(request.nextUrl.searchParams.get("q"), request.nextUrl.searchParams.get("tags"));
}

// Use a body for unpublished draft text so it never appears in the request URL.
export async function POST(request: Request) {
  if (!validateSameOriginMutation(request).allowed) {
    return NextResponse.json({ error: "Origin rejected." }, { status: 403, headers: NO_STORE_HEADERS });
  }
  const body = await readBoundedJsonBody(request, { maxBytes: 4096 });
  if (!body.ok || !body.value || typeof body.value !== "object") {
    return NextResponse.json({ error: "Invalid search." }, { status: body.ok ? 400 : body.status, headers: NO_STORE_HEADERS });
  }
  const { q, tags } = body.value as Record<string, unknown>;
  return search(typeof q === "string" ? q : null, typeof tags === "string" ? tags : null);
}

async function search(q: string | null, tagText: string | null) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(user, config)) {
    return NextResponse.json(
      { error: "Sign in to search specifications." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const rawQuery = (q ?? "").trim().slice(0, 400);
  const rawTags = (tagText ?? "").trim().slice(0, 200);
  const tags = parseTagsInput(rawTags);
  const terms = extractDiscoveryTerms(rawQuery, tags);

  if (terms.length === 0 && tags.length === 0) {
    return NextResponse.json(
      { matches: [], searchedCount: 0 },
      { status: 200, headers: NO_STORE_HEADERS },
    );
  }

  const candidates = await db.project
    .findMany({
      where: publicFeedWhere,
      orderBy: [{ voteCount: "desc" }, { updatedAt: "desc" }],
      take: 150,
      select: {
        slug: true,
        title: true,
        description: true,
        status: true,
        tags: true,
        voteCount: true,
        _count: { select: { requirements: true } },
        acceptedSolution: {
          select: {
            summary: true,
            deliverableUrl: true,
            repositoryUrl: true,
            author: { select: { username: true, name: true } },
          },
        },
      },
    })
    .catch(() => null);
  if (!candidates) {
    return NextResponse.json({ error: "Catalog search unavailable." }, { status: 503, headers: NO_STORE_HEADERS });
  }

  const matches = matchInternalDiscoveryProjects(
    candidates.map((p) => ({
      slug: p.slug,
      title: p.title,
      description: p.description,
      status: p.status,
      tags: p.tags,
      voteCount: p.voteCount,
      requirementCount: p._count.requirements,
      acceptedSolution: p.acceptedSolution
        ? {
            summary: p.acceptedSolution.summary,
            deliverableUrl: p.acceptedSolution.deliverableUrl,
            repositoryUrl: p.acceptedSolution.repositoryUrl,
            authorLabel: p.acceptedSolution.author.username
              ? `@${p.acceptedSolution.author.username}`
              : (p.acceptedSolution.author.name ?? "builder"),
          }
        : null,
    })),
    rawQuery,
    tags,
    6,
  );

  return NextResponse.json(
    {
      matches,
      searchedCount: candidates.length,
    },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
