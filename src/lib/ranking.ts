/**
 * Community ranking & feed sorting for public Requirements projects.
 * Private projects are always excluded from public discovery feeds.
 */

import type { ProjectStatus, ProjectVisibility } from "./entitlements.ts";

export type FeedSort = "trending" | "top" | "newest" | "bounties";

export type BountyFeedStatus = "UNFUNDED" | "FUNDED" | "RELEASED" | "REFUNDED" | "DISPUTED";

export interface RankableProject {
  id: string;
  visibility: ProjectVisibility;
  status: ProjectStatus;
  voteCount: number;
  createdAt: Date;
  bountyAmountCents?: number | null;
  bountyStatus?: BountyFeedStatus | null;
  title?: string;
  description?: string;
  tags?: readonly string[];
}

export interface FeedFilterOptions {
  query?: string | null;
  tag?: string | null;
  tags?: readonly string[];
}

/**
 * Only FUNDED (active escrow) bounties qualify as active paid bounties in public feeds.
 * If bountyStatus is omitted (simple callers/fixtures), positive bountyAmountCents is treated as funded.
 */
export function hasActiveFundedBounty(project: RankableProject): boolean {
  const amount = project.bountyAmountCents ?? 0;
  if (amount <= 0) return false;
  if (project.bountyStatus === undefined || project.bountyStatus === null) return true;
  return project.bountyStatus === "FUNDED";
}

const GRAVITY = 1.5;

/**
 * Time-decayed community ranking formula:
 *   score = (votes + 1) / (age_hours + 2)^1.5
 */
export function computeTrendingScore(
  voteCount: number,
  createdAt: Date,
  now: Date = new Date(),
): number {
  const safeVotes = Math.max(0, voteCount);
  const ageMs = Math.max(0, now.getTime() - createdAt.getTime());
  const ageHours = ageMs / (1000 * 60 * 60);
  return (safeVotes + 1) / Math.pow(ageHours + 2, GRAVITY);
}

/**
 * Filters out private/draft/cancelled projects, applies optional search/tag filters,
 * and sorts the public discovery feed.
 */
export function rankPublicFeed<T extends RankableProject>(
  projects: readonly T[],
  sort: FeedSort = "trending",
  now: Date = new Date(),
  filters: FeedFilterOptions = {},
): T[] {
  let publicVisible = projects.filter(
    (p) => p.visibility === "PUBLIC" && p.status !== "DRAFT" && p.status !== "CANCELLED",
  );

  const tags = (filters.tags ?? [filters.tag ?? ""]).map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (tags.length) {
    publicVisible = publicVisible.filter((p) =>
      tags.every((tag) => p.tags?.some((t) => t.toLowerCase() === tag)),
    );
  }

  const normalizedQuery = filters.query?.trim().toLowerCase();
  if (normalizedQuery) {
    publicVisible = publicVisible.filter((p) => {
      const haystack = [p.title ?? "", p.description ?? "", ...(p.tags ?? [])]
        .join(" ")
        .toLowerCase();
      return haystack.includes(normalizedQuery);
    });
  }

  const filtered =
    sort === "bounties" ? publicVisible.filter((p) => hasActiveFundedBounty(p)) : publicVisible;

  return [...filtered].sort((a, b) => {
    if (sort === "top") {
      if (b.voteCount !== a.voteCount) return b.voteCount - a.voteCount;
      return b.createdAt.getTime() - a.createdAt.getTime();
    }
    if (sort === "newest") {
      return b.createdAt.getTime() - a.createdAt.getTime();
    }
    if (sort === "bounties") {
      const diff = (b.bountyAmountCents ?? 0) - (a.bountyAmountCents ?? 0);
      if (diff !== 0) return diff;
      return computeTrendingScore(b.voteCount, b.createdAt, now) - computeTrendingScore(a.voteCount, a.createdAt, now);
    }
    const scoreDiff =
      computeTrendingScore(b.voteCount, b.createdAt, now) -
      computeTrendingScore(a.voteCount, a.createdAt, now);
    if (scoreDiff !== 0) return scoreDiff;
    return b.createdAt.getTime() - a.createdAt.getTime();
  });
}
