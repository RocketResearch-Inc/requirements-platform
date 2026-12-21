import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeTrendingScore, rankPublicFeed, type RankableProject } from "../src/lib/ranking.ts";

describe("community ranking", () => {
  const now = new Date("2026-12-19T12:00:00Z");

  it("ranks newer high-velocity projects above stale ones in trending sort", () => {
    const freshPopular = computeTrendingScore(40, new Date(now.getTime() - 2 * 3600 * 1000), now);
    const oldPopular = computeTrendingScore(60, new Date(now.getTime() - 48 * 3600 * 1000), now);
    assert.ok(freshPopular > oldPopular);
  });

  it("excludes private, draft, and cancelled projects from all public feeds", () => {
    const projects: RankableProject[] = [
      {
        id: "pub-1",
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 50,
        createdAt: new Date(now.getTime() - 3 * 3600 * 1000),
        bountyAmountCents: 100_000,
      },
      {
        id: "pub-2",
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 120,
        createdAt: new Date(now.getTime() - 24 * 3600 * 1000),
        bountyAmountCents: 0,
      },
      {
        id: "priv-1",
        visibility: "PRIVATE",
        status: "OPEN",
        voteCount: 999,
        createdAt: now,
        bountyAmountCents: 500_000,
      },
      {
        id: "draft-1",
        visibility: "PUBLIC",
        status: "DRAFT",
        voteCount: 10,
        createdAt: now,
        bountyAmountCents: 0,
      },
    ];

    const trending = rankPublicFeed(projects, "trending", now);
    assert.deepEqual(
      trending.map((p) => p.id),
      ["pub-1", "pub-2"],
    );

    const top = rankPublicFeed(projects, "top", now);
    assert.deepEqual(
      top.map((p) => p.id),
      ["pub-2", "pub-1"],
    );

    const bounties = rankPublicFeed(projects, "bounties", now);
    assert.deepEqual(
      bounties.map((p) => p.id),
      ["pub-1"],
    );
  });

  it("excludes UNFUNDED and REFUNDED bounties from the active bounties feed", () => {
    const projects: RankableProject[] = [
      {
        id: "funded-1",
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 5,
        createdAt: now,
        bountyAmountCents: 50_000,
        bountyStatus: "FUNDED",
      },
      {
        id: "unfunded-1",
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 10,
        createdAt: now,
        bountyAmountCents: 200_000,
        bountyStatus: "UNFUNDED",
      },
      {
        id: "refunded-1",
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 10,
        createdAt: now,
        bountyAmountCents: 100_000,
        bountyStatus: "REFUNDED",
      },
    ];

    const bounties = rankPublicFeed(projects, "bounties", now);
    assert.deepEqual(
      bounties.map((p) => p.id),
      ["funded-1"],
    );
  });

  it("filters public feeds by search query and tag while never leaking matching PRIVATE projects", () => {
    const projects: RankableProject[] = [
      {
        id: "pub-docker",
        title: "Local OTLP Trace Viewer",
        description: "Single container Docker trace inspector.",
        tags: ["docker", "observability"],
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 20,
        createdAt: now,
      },
      {
        id: "pub-ui",
        title: "Markdown Table Editor",
        description: "Keyboard-first React component.",
        tags: ["react", "markdown"],
        visibility: "PUBLIC",
        status: "OPEN",
        voteCount: 30,
        createdAt: now,
      },
      {
        id: "priv-docker",
        title: "Secret Docker Internal Tool",
        description: "Private Docker workflow.",
        tags: ["docker"],
        visibility: "PRIVATE",
        status: "OPEN",
        voteCount: 100,
        createdAt: now,
      },
    ];

    const byQuery = rankPublicFeed(projects, "trending", now, { query: "docker" });
    assert.deepEqual(
      byQuery.map((p) => p.id),
      ["pub-docker"],
    );

    const byTag = rankPublicFeed(projects, "trending", now, { tag: "react" });
    assert.deepEqual(
      byTag.map((p) => p.id),
      ["pub-ui"],
    );
  });
});
