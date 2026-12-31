import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveBoundedDatabaseUrl } from "../src/lib/db.ts";

describe("Prisma singleton, bounded pool, sequential queries, and desktop feed grid", () => {
  it("caches globalThis.prisma unconditionally in production and registers graceful disconnect", () => {
    const dbSrc = readFileSync(new URL("../src/lib/db.ts", import.meta.url), "utf8");
    assert.doesNotMatch(
      dbSrc,
      /if\s*\(\s*process\.env\.NODE_ENV\s*!==\s*["']production["']\s*\)\s*\{\s*globalForPrisma\.prisma/,
      "db.ts must cache globalForPrisma.prisma in production too so separate Next.js route/proxy bundles share one pool",
    );
    assert.match(dbSrc, /globalForPrisma\.prisma\s*=\s*db;/);
    assert.match(dbSrc, /process\.once\(["']SIGTERM["']/);
    assert.match(dbSrc, /\$disconnect/);
  });

  it("bounds production DATABASE_URL connection_limit to 2 by default while respecting smaller limits and overrides", () => {
    const prod = { NODE_ENV: "production" };
    assert.equal(
      resolveBoundedDatabaseUrl("postgresql://u:p@db.internal:5432/app", prod),
      "postgresql://u:p@db.internal:5432/app?connection_limit=2&pool_timeout=15",
    );
    assert.equal(
      resolveBoundedDatabaseUrl("postgresql://fixture@127.0.0.1:5432/synthetic?connection_limit=3&connect_timeout=3", prod),
      "postgresql://fixture@127.0.0.1:5432/synthetic?connection_limit=2&connect_timeout=3&pool_timeout=15",
    );
    assert.equal(
      resolveBoundedDatabaseUrl("postgresql://fixture@127.0.0.1:5432/synthetic?connection_limit=1&connect_timeout=3", prod),
      "postgresql://fixture@127.0.0.1:5432/synthetic?connection_limit=1&connect_timeout=3&pool_timeout=15",
    );
    assert.equal(
      resolveBoundedDatabaseUrl("postgresql://u:p@db.internal:5432/app?connection_limit=5", {
        NODE_ENV: "production",
        PRISMA_CONNECTION_LIMIT: "4",
      }),
      "postgresql://u:p@db.internal:5432/app?connection_limit=4&pool_timeout=15",
    );
    // Development URL is untouched
    assert.equal(
      resolveBoundedDatabaseUrl("postgresql://u:p@localhost:5432/dev", { NODE_ENV: "development" }),
      "postgresql://u:p@localhost:5432/dev",
    );
  });

  it("avoids Promise.all Prisma fan-out across feed, notifications, account, sitemap, and moderation", () => {
    for (const rel of [
      "../src/components/ExploreFeed.tsx",
      "../src/app/api/account/notifications/route.ts",
      "../src/app/account/page.tsx",
      "../src/app/sitemap.ts",
      "../src/app/admin/moderation/page.tsx",
    ]) {
      const src = readFileSync(new URL(rel, import.meta.url), "utf8");
      assert.doesNotMatch(src, /Promise\.all\(/, `${rel} should execute Prisma queries sequentially`);
    }
    const feedSrc = readFileSync(new URL("../src/components/ExploreFeed.tsx", import.meta.url), "utf8");
    assert.match(feedSrc, /ids\.length === 0/);
    assert.match(feedSrc, /solutionRequirementResponse\?\.groupBy/);
    assert.doesNotMatch(feedSrc, /acceptedSolution:\s*\{[\s\S]*?responses:\s*\{/);
  });

  it("assigns explicit desktop grid areas to feed-tools, feed-main, and community-rail so the feed never compresses filters or spills into the 280px rail", () => {
    const feedSrc = readFileSync(new URL("../src/components/ExploreFeed.tsx", import.meta.url), "utf8");
    assert.match(feedSrc, /className="feed-sorts-bar /);
    assert.match(feedSrc, /className="feed-main /);
    const css = readFileSync(new URL("../src/app/townsquare.css", import.meta.url), "utf8");
    assert.match(css, /grid-template-columns:\s*200px minmax\(0, 1fr\) 280px;/);
    assert.match(css, /\.feed-tools\s*\{[\s\S]*?grid-area:\s*tools;/);
    assert.match(css, /\.feed-main,\s*\n\s*\[data-look="townsquare"\]\s*\.project-list,\s*\n\s*\[data-look="townsquare"\]\s*\.feed-empty\s*\{[\s\S]*?grid-area:\s*list;/);
    assert.match(css, /\.community-rail\s*\{\s*grid-area:\s*rail;/);
  });
});
