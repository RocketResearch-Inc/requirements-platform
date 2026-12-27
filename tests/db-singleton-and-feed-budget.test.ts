import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

describe("Prisma singleton and feed connection pool budget", () => {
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

  it("avoids Promise.all Prisma fan-out and nested responses joins in ExploreFeed", () => {
    const feedSrc = readFileSync(new URL("../src/components/ExploreFeed.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(feedSrc, /Promise\.all\(/);
    assert.match(feedSrc, /ids\.length === 0/);
    assert.match(feedSrc, /solutionRequirementResponse\?\.groupBy/);
    assert.doesNotMatch(feedSrc, /acceptedSolution:\s*\{[\s\S]*?responses:\s*\{/);
  });
});
