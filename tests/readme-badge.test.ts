import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildReadmeBadgeMarkdown,
  renderProjectBadgeSvg,
  resolveProjectBadgeContent,
} from "../src/lib/readme-badge.ts";

describe("Dynamic SVG GitHub README badge and copy snippet", () => {
  it("renders status-accurate XML-safe SVG badges for accepted, evaluating, and open specs", () => {
    const accepted = renderProjectBadgeSvg({
      appName: "GetReqs",
      status: "ACCEPTED",
      requirementCount: 10,
      mustHaveCount: 8,
      acceptedMetMustCount: 8,
      acceptedMetTotalCount: 9,
    });
    assert.match(accepted, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(accepted, /8\/8 MUST met/);
    assert.match(accepted, /#10b981/);

    const open = renderProjectBadgeSvg({
      appName: "GetReqs <Demo>",
      status: "OPEN",
      requirementCount: 6,
      mustHaveCount: 4,
    });
    assert.match(open, /Open Spec · 6 reqs/);
    assert.match(open, /GetReqs &lt;Demo&gt;/);
    assert.ok(!open.includes("<Demo>"), "SVG text must be XML-escaped");

    assert.equal(
      resolveProjectBadgeContent({
        appName: "GetReqs",
        status: "EVALUATING",
        requirementCount: 5,
        mustHaveCount: 3,
      }).rightText,
      "Reviewing · 5 reqs",
    );
  });

  it("builds valid GitHub README Markdown linking badge.svg back to the spec or accepted proposal", () => {
    const md = buildReadmeBadgeMarkdown({
      appUrl: "https://getreqs.io/",
      appName: "GetReqs",
      slug: "cli-spec-validator",
      label: "GetReqs · 8/8 MUST met",
      proposalAnchorId: "proposal-sol_123",
    });
    assert.equal(
      md,
      "[![GetReqs · 8/8 MUST met](https://getreqs.io/projects/cli-spec-validator/badge.svg)](https://getreqs.io/projects/cli-spec-validator#proposal-sol_123)",
    );
  });

  it("guards /projects/[slug]/badge.svg with publicFeedWhere and canBrowsePublic", () => {
    const route = readFileSync(
      new URL("../src/app/projects/[slug]/badge.svg/route.ts", import.meta.url),
      "utf8",
    );
    assert.match(route, /canBrowsePublic\(null, config\)/);
    assert.match(route, /publicFeedWhere/);
    assert.match(route, /image\/svg\+xml/);
    assert.match(route, /nosniff/);

    const panel = readFileSync(new URL("../src/components/SolutionsPanel.tsx", import.meta.url), "utf8");
    assert.match(panel, /CopyBadgeButton/);
  });
});
