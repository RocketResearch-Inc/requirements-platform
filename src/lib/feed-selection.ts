import { rankPublicFeed, type RankableProject } from "./ranking.ts";
import type { parseFeedQuery } from "./feed-query.ts";

type Search = ReturnType<typeof parseFeedQuery>;
type Candidate = RankableProject & {
  bounty: { amountCents: number; status: NonNullable<RankableProject["bountyStatus"]> } | null;
};

export const publicFeedWhere = {
  visibility: "PUBLIC" as const,
  status: { in: ["OPEN" as const, "EVALUATING" as const, "ACCEPTED" as const] },
};

/**
 * Rank lightweight pages, keeping only the best 100 matches. Fetch full relations
 * for those IDs only and recheck visibility when reading the actual cards.
 */
export async function selectFeedIds(
  search: Search,
  now: Date,
  readPage: (args: ReturnType<typeof candidatePage>) => Promise<Candidate[]>,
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
    best = rankPublicFeed([...best, ...candidates], search.sort, now, search).slice(0, 100);
    if (rows.length < args.take) break;
    after = rows[rows.length - 1].id;
  }
  return best.map((p) => p.id);
}

function candidatePage({ tags, query, sort }: Search, after?: string) {
  const normalizedQuery = query.trim();
  const normalizedTagQuery = normalizedQuery.toLowerCase().replace(/[^a-z0-9-]/g, "");
  return {
    where: {
      ...publicFeedWhere,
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
