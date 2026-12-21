import type { FeedSort } from "./ranking.ts";
import { parseTagsInput } from "./validation.ts";

export type FeedSearchParams = {
  sort?: string | string[];
  q?: string | string[];
  tag?: string | string[];
};

export function parseFeedSort(value?: string): FeedSort {
  const sort = value?.toLowerCase();
  if (sort === "rewards" || sort === "bounties") return "bounties";
  return sort === "top" || sort === "newest" ? sort : "trending";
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
    query: (values("q")[0] ?? "").trim(),
    tags: parseTagsInput(values("tag").join(",")),
  };
}

export function buildFeedHref(
  basePath: "/" | "/explore",
  { sort, query, tags = [] }: { sort: FeedSort; query?: string | null; tags?: readonly string[] },
) {
  const qs = new URLSearchParams();
  if (sort !== "trending" || query || tags.length) qs.set("sort", sort === "bounties" ? "rewards" : sort);
  if (query) qs.set("q", query);
  for (const tag of tags) qs.append("tag", tag);
  return qs.size ? `${basePath}?${qs}` : basePath;
}

export function buildSavedFilterHref(filter: { sort: string; query: string | null; tags: string[] }) {
  return buildFeedHref("/", { ...filter, sort: parseFeedSort(filter.sort) });
}
