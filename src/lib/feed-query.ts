import type { FeedSort } from "./ranking.ts";
import { parseTagsInput } from "./validation.ts";

export type FeedStatusFilter = "all" | "open" | "accepted";

export type FeedSearchParams = {
  sort?: string | string[];
  status?: string | string[];
  q?: string | string[];
  tag?: string | string[];
  page?: string | string[];
};

export function parseFeedSort(value?: string): FeedSort {
  const sort = value?.toLowerCase();
  if (sort === "rewards" || sort === "bounties") return "bounties";
  return sort === "top" || sort === "newest" ? sort : "trending";
}

export function parseFeedStatus(value?: string): FeedStatusFilter {
  const status = value?.trim().toLowerCase();
  return status === "open" || status === "accepted" ? status : "all";
}

export function parseFeedPage(value?: string): number {
  if (!value || !/^[1-9][0-9]{0,2}$/.test(value.trim())) return 1;
  return Math.min(Number(value.trim()), 500);
}

/** Match App Router's arrays and URLSearchParams, including older single-tag links. */
export function parseFeedQuery(params: FeedSearchParams | URLSearchParams) {
  const values = (key: keyof FeedSearchParams) => {
    if (params instanceof URLSearchParams) return params.getAll(key);
    const raw = params[key];
    return Array.isArray(raw) ? raw : [raw ?? ""];
  };
  return {
    sort: parseFeedSort(values("sort")[0]),
    status: parseFeedStatus(values("status")[0]),
    query: (values("q")[0] ?? "").trim(),
    tags: parseTagsInput(values("tag").join(",")),
    page: parseFeedPage(values("page")[0]),
  };
}

export function buildFeedHref(
  basePath: "/" | "/explore",
  {
    sort,
    status = "all",
    query,
    tags = [],
    page = 1,
  }: { sort: FeedSort; status?: FeedStatusFilter; query?: string | null; tags?: readonly string[]; page?: number },
) {
  const qs = new URLSearchParams();
  if (sort !== "trending" || query || tags.length) qs.set("sort", sort === "bounties" ? "rewards" : sort);
  if (status !== "all") qs.set("status", status);
  if (query) qs.set("q", query);
  for (const tag of tags) qs.append("tag", tag);
  if (page > 1) qs.set("page", String(page));
  return qs.size ? `${basePath}?${qs}` : basePath;
}

export function buildSavedFilterHref(filter: { sort: string; query: string | null; tags: string[] }) {
  return buildFeedHref("/", { ...filter, sort: parseFeedSort(filter.sort) });
}
