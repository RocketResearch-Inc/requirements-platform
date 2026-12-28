import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isSafeHttpUrl, parseInlineMarkdown, parseSafeMarkdown } from "../src/lib/safe-markdown.ts";
import { formatRelativeTime } from "../src/lib/time-format.ts";

describe("Vibrant posts & living spec sheet: safe Markdown, relative timestamps, and UI wiring", () => {
  it("parses structured Markdown blocks and inline syntax safely without allowing unsafe URLs", () => {
    assert.equal(isSafeHttpUrl("https://getreqs.io/projects/demo"), true);
    assert.equal(isSafeHttpUrl("http://localhost:3000"), true);
    assert.equal(isSafeHttpUrl("javascript:alert(1)"), false);
    assert.equal(isSafeHttpUrl("data:text/html,<script>alert(1)</script>"), false);

    const blocks = parseSafeMarkdown([
      "## Overview",
      "Build a **fast** *typed* CLI using `pnpm` and see [docs](https://getreqs.io) or [bad](javascript:alert(1)).",
      "",
      "- Item one",
      "- Item two",
      "",
      "1. First step",
      "2. Second step",
      "",
      "> Keep specs crisp and testable.",
      "",
      "```ts",
      "export const ok = true;",
      "```",
    ].join("\n"));

    assert.equal(blocks[0]?.kind, "heading");
    assert.equal(blocks[1]?.kind, "paragraph");
    assert.equal(blocks[2]?.kind, "ul");
    assert.equal(blocks[3]?.kind, "ol");
    assert.equal(blocks[4]?.kind, "blockquote");
    assert.equal(blocks[5]?.kind, "code");

    const inline = parseInlineMarkdown("See [safe](https://www.compair.sh) and [evil](javascript:alert(1))");
    assert.ok(inline.some((t) => t.kind === "link" && t.href === "https://www.compair.sh"));
    assert.ok(!inline.some((t) => t.kind === "link" && t.href.startsWith("javascript:")));
  });

  it("formats deterministic relative timestamps", () => {
    const now = new Date("2026-12-27T18:00:00Z");
    assert.equal(formatRelativeTime(new Date("2026-12-27T17:59:40Z"), now), "Just now");
    assert.equal(formatRelativeTime(new Date("2026-12-27T17:45:00Z"), now), "15m ago");
    assert.equal(formatRelativeTime(new Date("2026-12-27T14:00:00Z"), now), "4h ago");
    assert.equal(formatRelativeTime(new Date("2026-12-26T12:00:00Z"), now), "Yesterday");
    assert.equal(formatRelativeTime(new Date("2026-12-24T12:00:00Z"), now), "3d ago");
    assert.equal(formatRelativeTime(new Date("2026-11-05T12:00:00Z"), now), "Nov 5");
    assert.equal(formatRelativeTime(new Date("2025-11-05T12:00:00Z"), now), "Nov 5, 2025");
  });

  it("wires RichText, lightbox modal, recently shipped spotlight, and live requirement scorecard", () => {
    const richTextSrc = readFileSync(new URL("../src/components/RichText.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(richTextSrc, /dangerouslySetInnerHTML/);

    const feedSrc = readFileSync(new URL("../src/components/ExploreFeed.tsx", import.meta.url), "utf8");
    assert.match(feedSrc, /shipped-spotlight/);
    assert.match(feedSrc, /status-live-dot/);
    assert.match(feedSrc, /accepted-card-banner/);
    assert.match(feedSrc, /card-overflow-menu/);

    const projectSrc = readFileSync(new URL("../src/app/projects/[slug]/page.tsx", import.meta.url), "utf8");
    assert.match(projectSrc, /RichText/);
    assert.match(projectSrc, /spec-snapshot-strip/);
    assert.match(projectSrc, /acceptedCoverageByReq/);

    const imagesSrc = readFileSync(new URL("../src/components/ProjectImagesManager.tsx", import.meta.url), "utf8");
    assert.match(imagesSrc, /lightboxIndex/);
    assert.match(imagesSrc, /aria-modal="true"/);

    // Header ribbon must stay 3px (not inherit header > div min-height)
    const layoutSrc = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
    assert.match(layoutSrc, /<span className="brand-header-ribbon"/);
    assert.doesNotMatch(layoutSrc, /<div className="brand-header-ribbon"/);
    const cssSrc = readFileSync(new URL("../src/app/townsquare.css", import.meta.url), "utf8");
    assert.match(cssSrc, /header > div:not\(\.brand-header-ribbon\)/);
    assert.match(cssSrc, /\.brand-header-ribbon\s*\{[\s\S]*?min-height:\s*0;/);

    // Mobile notifications popover uses viewport-safe fixed left/right insets + pointerdown + close button + focus/open refresh
    const notifSrc = readFileSync(new URL("../src/components/NotificationsMenu.tsx", import.meta.url), "utf8");
    assert.match(notifSrc, /fixed left-3 right-3/);
    assert.match(notifSrc, /pointerdown/);
    assert.match(notifSrc, /Close notifications/);
    assert.match(notifSrc, /Refresh notifications/);
    assert.match(notifSrc, /visibilitychange/);
    assert.match(notifSrc, /addEventListener\("focus"/);
    assert.match(notifSrc, /inFlightRef/);
    assert.match(notifSrc, /cache:\s*"no-store"/);

    // Public /u/[username] profile shares RichText, relative timestamps, and deliverable/repo pill parity
    const profileSrc = readFileSync(new URL("../src/app/u/[username]/page.tsx", import.meta.url), "utf8");
    assert.match(profileSrc, /<RichText\b/);
    assert.match(profileSrc, /formatRelativeTime/);
    assert.match(profileSrc, /Live Deliverable/);
    assert.match(profileSrc, /Source Repository/);

    // Homepage, /explore, and /u/[username] explicitly declare /og-card.png
    for (const rel of ["../src/app/page.tsx", "../src/app/explore/page.tsx", "../src/app/u/[username]/page.tsx"]) {
      const pageSrc = readFileSync(new URL(rel, import.meta.url), "utf8");
      assert.match(pageSrc, /\/og-card\.png/, `${rel} should include /og-card.png in OpenGraph metadata`);
    }
  });
});
