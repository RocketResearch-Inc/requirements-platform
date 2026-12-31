import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  ALTERNATIVES_SCHEMA_VERSION,
  buildAlternativesResearchPrompt,
  buildMatrixRequirementRefs,
  matchInternalDiscoveryProjects,
  parseAlternativesImportJson,
  rankAlternativeCandidates,
  sanitizeExternalHttpsUrl,
  scoreAlternativeCandidate,
  type AlternativeCandidate,
} from "../src/lib/existing-solutions.ts";
import {
  createInitialInterviewAnswers,
  detectIdeaCategory,
  parseExistingToolsList,
  synthesizeInterviewSpec,
} from "../src/lib/guided-interview.ts";

describe("Rules-based Guided Requirements Interview engine", () => {
  it("detects appropriate idea categories from plain-language descriptions", () => {
    assert.equal(
      detectIdeaCategory("An iPad vector illustration app with Apple Pencil support"),
      "creative-mobile",
    );
    assert.equal(
      detectIdeaCategory("Monitor Claude Code and Codex transcripts for instruction drift"),
      "ai-agent",
    );
    assert.equal(
      detectIdeaCategory("A fast Rust CLI that checks git diff in CI"),
      "dev-cli",
    );
    assert.equal(
      detectIdeaCategory("A Chrome extension to group research tabs locally"),
      "browser-ext",
    );
    assert.equal(
      detectIdeaCategory("A shared family pantry planner web app"),
      "web-app",
    );
    assert.equal(detectIdeaCategory("Something useful for my workshop"), "general");
  });

  it("keeps confirmed requirements strictly separate from unconfirmed suggestions", () => {
    const answers = {
      ...createInitialInterviewAnswers(),
      idea: "An iPad vector illustration app with native Affinity import and no AI",
      targetUsers: "Illustrators working offline on iPad",
      problemContext: "Current apps either lock features behind subscriptions or clutter the canvas.",
      existingToolsRaw: "Graphic, Amadine, Affinity V2, graphic",
      existingShortcomings: "Amadine lacks Affinity import; Affinity V2 UX feels heavy.",
      confirmedCapabilities: ["Apple Pencil pressure support", "Clean vector editing"],
      confirmedConstraints: ["Native Affinity import", "AI-free environment"],
      customNiceToHaves: ["Custom brush presets"],
      deliverableFormat: "Native iPadOS app with local file storage",
      pricingPreference: "One-time purchase under $30",
    };

    const result = synthesizeInterviewSpec(answers);
    assert.equal(result.category.id, "creative-mobile");
    assert.deepEqual(result.seededToolNames, ["Graphic", "Amadine", "Affinity V2"]);

    // Only explicitly confirmed items appear in draft.requirements
    assert.equal(result.draft.requirements.length, 5);
    assert.equal(
      result.draft.requirements.filter((r) => r.priority === "MUST_HAVE").length,
      4,
    );
    assert.equal(
      result.draft.requirements.filter((r) => r.priority === "NICE_TO_HAVE").length,
      1,
    );

    // Unconfirmed category suggestions remain strictly outside draft.requirements
    assert.ok(result.suggestedAdditions.length > 0);
    for (const suggestion of result.suggestedAdditions) {
      assert.equal(suggestion.origin, "suggested");
      assert.equal(
        result.draft.requirements.some((r) => r.title === suggestion.title),
        false,
      );
    }

    assert.match(result.draft.description, /Reviewed or tried:\*\* Graphic, Amadine, Affinity V2/);
    assert.match(result.draft.description, /## Budget & Pricing Preference\n- One-time purchase under \$30/);
    assert.doesNotMatch(result.draft.deliverable, /One-time purchase under \$30/);
    assert.doesNotMatch(result.draft.deliverable, /\.\./);
  });

  it("parses and deduplicates existing tools lists safely", () => {
    assert.deepEqual(
      parseExistingToolsList("- Graphic\n* Amadine; affinity v2, AMADINE, x"),
      ["Graphic", "Amadine", "affinity v2"],
    );
  });
});

describe("Existing Solution Discovery & Dynamic Coverage Matrix", () => {
  const baseReqs = buildMatrixRequirementRefs([
    { title: "Apple Pencil support", priority: "MUST_HAVE" },
    { title: "Native Affinity import", priority: "MUST_HAVE" },
    { title: "AI-free environment", priority: "MUST_HAVE" },
    { title: "Custom brush sync", priority: "NICE_TO_HAVE" },
  ]);

  const candidates: AlternativeCandidate[] = [
    {
      id: "amadine",
      name: "Amadine",
      kind: "EXISTING_PRODUCT",
      url: "https://amadine.com",
      summary: "Vector drawing app for iPad and Mac",
      pricing: "$19.99 one-time",
      assessments: [
        {
          requirementKey: "REQ-1",
          status: "MET",
          source: "REQUESTER_CONFIRMED",
          evidence: "Tested with Apple Pencil 2.",
          sourceUrl: "https://amadine.com/features",
          uncertainty: null,
        },
        {
          requirementKey: "REQ-2",
          status: "UNMET",
          source: "DOCUMENTED",
          evidence: "Supports SVG/EPS/PDF, not .afdesign.",
          sourceUrl: "https://amadine.com/formats",
          uncertainty: null,
        },
        {
          requirementKey: "REQ-3",
          status: "UNKNOWN",
          source: "DOCUMENTED",
          evidence: null,
          sourceUrl: null,
          uncertainty: "Need to confirm roadmap policy.",
        },
      ],
    },
    {
      id: "ideal-tool",
      name: "CleanVector",
      kind: "EXISTING_PRODUCT",
      url: "https://example.com/cleanvector",
      summary: "Hypothetical full match",
      pricing: "One-time $25",
      assessments: [
        {
          requirementKey: "REQ-1",
          status: "MET",
          source: "COMMUNITY_TESTED",
          evidence: "Smooth pencil curves.",
          sourceUrl: null,
          uncertainty: null,
        },
        {
          requirementKey: "REQ-2",
          status: "MET",
          source: "REQUESTER_CONFIRMED",
          evidence: "Imports .afdesign cleanly.",
          sourceUrl: null,
          uncertainty: null,
        },
        {
          requirementKey: "REQ-3",
          status: "MET",
          source: "REQUESTER_CONFIRMED",
          evidence: "Offline-only binary with zero AI.",
          sourceUrl: null,
          uncertainty: null,
        },
      ],
    },
  ];

  it("ranks candidates and recalculates dynamically when priorities change", () => {
    const ranked = rankAlternativeCandidates(candidates, baseReqs);
    assert.equal(ranked[0]?.candidate.name, "CleanVector");
    assert.equal(ranked[0]?.outcome, "COMPLETE_MATCH");
    assert.equal(ranked[0]?.matchPercent, 100);
    assert.equal(ranked[0]?.verifiedCellCount, 3);

    assert.equal(ranked[1]?.candidate.name, "Amadine");
    assert.equal(ranked[1]?.outcome, "DEALBREAKER_FAILED");
    assert.deepEqual(ranked[1]?.unmetMustKeys, ["REQ-2"]);

    // Downgrading REQ-2 to NICE_TO_HAVE removes the dealbreaker failure immediately
    const relaxedReqs = buildMatrixRequirementRefs([
      { title: "Apple Pencil support", priority: "MUST_HAVE" },
      { title: "Native Affinity import", priority: "NICE_TO_HAVE" },
      { title: "AI-free environment", priority: "MUST_HAVE" },
      { title: "Custom brush sync", priority: "NICE_TO_HAVE" },
    ]);
    const rescored = scoreAlternativeCandidate(candidates[0], relaxedReqs);
    assert.equal(rescored.outcome, "PARTIAL_MATCH");
    assert.deepEqual(rescored.unmetMustKeys, []);
    assert.deepEqual(rescored.unknownMustKeys, ["REQ-3"]);
  });

  it("builds conservative BYO-AI prompts and imports JSON safely while enforcing DOCUMENTED provenance", () => {
    const prompt = buildAlternativesResearchPrompt({
      title: "iPad Vector Illustration App",
      description: "Offline vector editor",
      deliverable: "iPadOS app",
      requirements: baseReqs,
      existingCandidateNames: ["Amadine", "Graphic"],
    });
    assert.match(prompt, /REQ-1 \(MUST\)/);
    assert.match(prompt, /Amadine, Graphic/);
    assert.match(prompt, /getreqs\.alternatives\.v1/);

    const imported = parseAlternativesImportJson(
      "```json\n" +
        JSON.stringify({
          schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
          candidates: [
            {
              name: "Graphic",
              url: "https://example.com/graphic",
              pricing: "$8.99",
              summary: "Lightweight vector tool",
              assessments: [
                {
                  requirementKey: "REQ-1",
                  status: "MET",
                  source: "REQUESTER_CONFIRMED", // Must be downgraded to DOCUMENTED on import
                  evidence: "App Store page lists Apple Pencil support.",
                  sourceUrl: "https://example.com/graphic-docs",
                  uncertainty: null,
                },
                {
                  requirementKey: "REQ-2",
                  status: "UNMET",
                  evidence: "No native Affinity import.",
                  sourceUrl: "javascript:alert(1)", // Must be stripped
                },
                {
                  requirementKey: "REQ-99", // Unknown key must be ignored
                  status: "MET",
                },
              ],
            },
          ],
        }) +
        "\n```",
      baseReqs,
    );

    assert.equal(imported.ok, true);
    if (imported.ok) {
      assert.equal(imported.candidates.length, 1);
      const graphic = imported.candidates[0];
      assert.equal(graphic.assessments.length, 2);
      assert.equal(graphic.assessments[0]?.source, "DOCUMENTED");
      assert.equal(graphic.assessments[1]?.sourceUrl, null);
    }

    assert.equal(sanitizeExternalHttpsUrl("javascript:alert(1)"), null);
    assert.equal(sanitizeExternalHttpsUrl("https://user:pass@example.com"), null);
    assert.equal(sanitizeExternalHttpsUrl("https://example.com/docs"), "https://example.com/docs");
  });

  it("matches public GetReqs specs & boosts accepted solutions in internal discovery", () => {
    const matches = matchInternalDiscoveryProjects(
      [
        {
          slug: "drift-monitor",
          title: "AI coding agent monitor that flags drift",
          description: "Watches Claude Code and Codex sessions for instruction drift.",
          status: "ACCEPTED",
          tags: ["ai-agents", "claude-code", "codex"],
          voteCount: 5,
          requirementCount: 7,
          acceptedSolution: {
            summary: "Intention Ally monitors Codex and Claude Code sessions.",
            deliverableUrl: "https://compair.sh",
            repositoryUrl: null,
            authorLabel: "@compair-steven",
          },
        },
        {
          slug: "pantry-app",
          title: "Family pantry expiry tracker",
          description: "Track groceries and recipes offline.",
          status: "OPEN",
          tags: ["productivity", "household"],
          voteCount: 10,
          requirementCount: 4,
          acceptedSolution: null,
        },
      ],
      "Claude Code drift monitor",
      ["ai-agents"],
    );

    assert.equal(matches.length, 1);
    assert.equal(matches[0]?.slug, "drift-monitor");
    assert.ok(matches[0]!.score > 0);
  });

  it("keeps /api/projects/discover strictly public-only and preserves safe Spec Builder handoff", () => {
    const discoverRoute = readFileSync(
      new URL("../src/app/api/projects/discover/route.ts", import.meta.url),
      "utf8",
    );
    assert.match(discoverRoute, /canBrowsePublic/);
    assert.match(discoverRoute, /publicFeedWhere/);
    assert.match(discoverRoute, /private, no-store, max-age=0/);
    assert.match(discoverRoute, /noindex, nofollow, noarchive/);

    const workbench = readFileSync(
      new URL("../src/components/SpecBuilderWorkbench.tsx", import.meta.url),
      "utf8",
    );
    assert.match(workbench, /Guide me/);
    assert.match(workbench, /I have a spec/);
    assert.match(workbench, /ExistingSolutionsMatrix/);
    assert.match(workbench, /reorderRequirements/);
    assert.match(workbench, /acceptanceChecks:\s*draft\.acceptanceChecks\.trim\(\)/);
    assert.match(workbench, /Open posting form in a new tab/);
  });
});
