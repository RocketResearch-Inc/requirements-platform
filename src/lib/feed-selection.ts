import { rankPublicFeed, type RankableProject } from "./ranking.ts";
import type { parseFeedQuery } from "./feed-query.ts";

type Search = ReturnType<typeof parseFeedQuery>;
type Candidate = RankableProject & {
  bounty: { amountCents: number; status: NonNullable<RankableProject["bountyStatus"]> } | null;
};

export const DEFAULT_FEED_PAGE_SIZE = 20;
const MAX_RANKED_CANDIDATES = 100;

export const publicFeedWhere = {
  visibility: "PUBLIC" as const,
  status: { in: ["OPEN" as const, "EVALUATING" as const, "ACCEPTED" as const] },
};

// The dynamic OG route reads through publicFeedWhere. Cancelled pages remain
// readable, but must use the generic card without exposing an attachment.
export function projectSocialImageUrl(
  origin: string,
  project: { visibility: string; status: string; slug: string },
): string | null {
  if (project.visibility !== publicFeedWhere.visibility) return null;
  if (project.status === "CANCELLED") return origin + "/og-card.png";
  if (!publicFeedWhere.status.in.some(status => status === project.status)) return null;
  return origin + "/projects/" + encodeURIComponent(project.slug) + "/og";
}

// Identical eligibility for direct reads, metadata, discovery and sitemap.
// A username alone never makes a profile public.
export const publicPortfolioWhere = {
  betaRemoval: null,
  OR: [
    { projects: { some: publicFeedWhere } },
    { solutions: { some: {
      status: "ACCEPTED" as const,
      project: { visibility: "PUBLIC" as const, status: "ACCEPTED" as const },
    } } },
  ],
};

export interface FeedPaginationMeta {
  page: number;
  pageSize: number;
  totalCount: number;
  totalPages: number;
  hasPrevPage: boolean;
  hasNextPage: boolean;
}

export function paginateFeedItems<T>(
  items: readonly T[],
  page: number,
  pageSize = DEFAULT_FEED_PAGE_SIZE,
): { items: T[]; pagination: FeedPaginationMeta } {
  const safeSize = Math.min(Math.max(pageSize, 1), 100);
  const totalCount = items.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / safeSize));
  const safePage = Math.min(Math.max(page, 1), totalPages);
  const start = (safePage - 1) * safeSize;
  return {
    items: items.slice(start, start + safeSize),
    pagination: {
      page: safePage,
      pageSize: safeSize,
      totalCount,
      totalPages,
      hasPrevPage: safePage > 1,
      hasNextPage: safePage < totalPages,
    },
  };
}

/**
 * Rank lightweight pages, keeping only the top matches. Fetch full relations
 * for those IDs only and recheck visibility when reading the actual cards.
 */
export async function selectFeedIds(
  search: Search,
  now: Date,
  readPage: (args: ReturnType<typeof candidatePage>) => Promise<Candidate[]>,
  maxItems = MAX_RANKED_CANDIDATES,
) {
  let best: RankableProject[] = [];
  let after: string | undefined;
  for (;;) {
    const args = candidatePage(search, after);
    const rows = await readPage(args);
    const candidates = rows.map((p) => ({
      ...p,
      bountyAmountCents: p.bounty?.amountCents,
      bountyStatus: p.bounty?.status,
    }));
    best = rankPublicFeed([...best, ...candidates], search.sort, now, search).slice(0, maxItems);
    if (rows.length < args.take) break;
    after = rows[rows.length - 1].id;
  }
  return best.map((p) => p.id);
}

function candidatePage({ tags, query, sort, status }: Search, after?: string) {
  const normalizedQuery = query.trim();
  const normalizedTagQuery = normalizedQuery.toLowerCase().replace(/[^a-z0-9-]/g, "");
  const statusFilter =
    status === "open"
      ? { in: ["OPEN" as const, "EVALUATING" as const] }
      : status === "accepted"
        ? { in: ["ACCEPTED" as const] }
        : publicFeedWhere.status;
  return {
    where: {
      ...publicFeedWhere,
      status: statusFilter,
      ...(after ? { id: { gt: after } } : {}),
      ...(tags.length ? { tags: { hasEvery: tags } } : {}),
      ...(normalizedQuery
        ? {
            OR: [
              { title: { contains: normalizedQuery, mode: "insensitive" as const } },
              { description: { contains: normalizedQuery, mode: "insensitive" as const } },
              ...(normalizedTagQuery ? [{ tags: { has: normalizedTagQuery } }] : []),
            ],
          }
        : {}),
      ...(sort === "bounties" ? { bounty: { is: { status: "FUNDED" as const } } } : {}),
    },
    orderBy: { id: "asc" as const },
    take: 250,
    select: {
      id: true, visibility: true, status: true, createdAt: true, voteCount: true,
      tags: true, title: Boolean(query), description: Boolean(query),
      bounty: { select: { amountCents: true, status: true } },
    } as const,
  };
}
