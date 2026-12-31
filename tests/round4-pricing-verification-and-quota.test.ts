import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  buildMatrixRequirementRefs,
  computeVerificationContextKey,
  evaluateCandidateBudgetFit,
  isCellHumanVerified,
  isCellSubstantiated,
  isCellVerificationStale,
  matchInternalDiscoveryProjects,
  mergeResearchCandidates,
  parseAlternativesImportJson,
  rankAlternativeCandidates,
  type AlternativeCandidate,
} from "../src/lib/existing-solutions.ts";
import {
  findOverlappingAiConstraints,
  mergeOverlappingAiConstraints,
} from "../src/lib/guided-interview.ts";
import { peekPostgresWriteRateLimit } from "../src/lib/shared-write-rate-limit.ts";
import {
  enforcePerUserMonthlyQuota,
  peekPerUserMonthlyQuota,
} from "../src/lib/write-rate-limit.ts";

const MUST_REQS = buildMatrixRequirementRefs([
  { title: "Opens and edits vector source files natively", priority: "MUST_HAVE" },
  { title: "Exports clean SVG with editable layers", priority: "MUST_HAVE" },
  { title: "Runs locally offline with zero account required", priority: "MUST_HAVE" },
]);

const HARD_CEILING = "$30/year subscription (Hard ceiling)";

const BASE_DESCRIPTION = [
  "Platform & environment: Tablet OS with stylus",
  "Primary tasks: Layer editing, SVG export",
  "Hands-on verification scenario: Open sample multi-layer file, move group, save and reopen cleanly.",
  `Budget preference: ${HARD_CEILING}`,
].join("\n");

function makeDocumentedAssessments(
  status: "MET" | "UNMET" = "MET",
  evidence = "Official user guide confirms native vector editing and export support.",
  sourceUrl = "https://example.org/docs/features",
) {
  return MUST_REQS.map((r) => ({
    requirementKey: r.key,
    status,
    source: "DOCUMENTED" as const,
    evidence,
    sourceUrl,
    uncertainty: null,
  }));
}

test("mergeResearchCandidates lets newer documented import supersede earlier documented price in both directions", () => {
  const highPrice = parseAlternativesImportJson(
    JSON.stringify({
      schemaVersion: "getreqs.alternatives.v1",
      candidates: [
        {
          name: "CanvasForge",
          url: "https://example.org/canvasforge",
          pricing: "$120/year",
          assessments: makeDocumentedAssessments("MET"),
        },
      ],
    }),
    MUST_REQS,
  );
  assert.equal(highPrice.ok, true);

  const lowPrice = parseAlternativesImportJson(
    JSON.stringify({
      schemaVersion: "getreqs.alternatives.v1",
      candidates: [
        {
          name: "CanvasForge",
          url: "https://example.org/canvasforge",
          pricing: "$20/year",
          assessments: makeDocumentedAssessments("MET"),
        },
      ],
    }),
    MUST_REQS,
  );
  assert.equal(lowPrice.ok, true);
  if (!highPrice.ok || !lowPrice.ok) return;

  // Direction 1: $120/year -> $20/year updates cleanly to Within ceiling
  const highToLow = mergeResearchCandidates(highPrice.candidates, lowPrice.candidates);
  assert.equal(highToLow[0].pricing, "$20/year");
  assert.equal(highToLow[0].pricingSource, "DOCUMENTED");
  assert.equal(highToLow[0].pricingConflict, null);
  const rankedLow = rankAlternativeCandidates(highToLow, MUST_REQS, {
    budgetText: HARD_CEILING,
    description: BASE_DESCRIPTION,
  });
  assert.equal(rankedLow[0].budgetEvaluation.status, "WITHIN_CEILING");
  assert.equal(rankedLow[0].outcome, "DOCUMENTED_MATCH");

  // Direction 2: $20/year -> $120/year updates cleanly to Exceeds ceiling
  const lowToHigh = mergeResearchCandidates(lowPrice.candidates, highPrice.candidates);
  assert.equal(lowToHigh[0].pricing, "$120/year");
  assert.equal(lowToHigh[0].pricingConflict, null);
  const rankedHigh = rankAlternativeCandidates(lowToHigh, MUST_REQS, {
    budgetText: HARD_CEILING,
    description: BASE_DESCRIPTION,
  });
  assert.equal(rankedHigh[0].budgetEvaluation.status, "EXCEEDS_CEILING");
  assert.equal(rankedHigh[0].outcome, "DEALBREAKER_FAILED");
});

test("mergeResearchCandidates flags pricing conflict for manual price and withholds positive budget fit until resolved", () => {
  const manualCandidate: AlternativeCandidate = {
    id: "manual-canvasforge",
    name: "CanvasForge",
    kind: "EXISTING_PRODUCT",
    url: "https://example.org/canvasforge",
    pricing: "$18/year",
    pricingSource: "MANUAL",
    pricingConflict: null,
    summary: "Entered manually by requester",
    rejected: true,
    rejectionReason: "Missing stylus tilt",
    assessments: makeDocumentedAssessments("MET"),
  };

  const importedConflict = parseAlternativesImportJson(
    JSON.stringify({
      schemaVersion: "getreqs.alternatives.v1",
      candidates: [
        {
          name: "CanvasForge",
          pricing: "$99/year",
          assessments: makeDocumentedAssessments("MET"),
        },
      ],
    }),
    MUST_REQS,
  );
  assert.equal(importedConflict.ok, true);
  if (!importedConflict.ok) return;

  const merged = mergeResearchCandidates([manualCandidate], importedConflict.candidates);
  assert.equal(merged[0].pricing, "$18/year");
  assert.equal(merged[0].pricingSource, "MANUAL");
  assert.equal(merged[0].pricingConflict, "$99/year");
  assert.equal(merged[0].rejected, true);
  assert.equal(merged[0].rejectionReason, "Missing stylus tilt");

  const budgetEval = evaluateCandidateBudgetFit(merged[0].pricing, HARD_CEILING, {
    pricingConflict: merged[0].pricingConflict,
  });
  assert.equal(budgetEval.status, "UNKNOWN");

  // Missing incoming price preserves existing price without clearing or flagging conflict
  const missingPriceImport = parseAlternativesImportJson(
    JSON.stringify({
      schemaVersion: "getreqs.alternatives.v1",
      candidates: [
        {
          name: "CanvasForge",
          assessments: makeDocumentedAssessments("MET"),
        },
      ],
    }),
    MUST_REQS,
  );
  assert.equal(missingPriceImport.ok, true);
  if (!missingPriceImport.ok) return;
  const preserved = mergeResearchCandidates(
    [{ ...manualCandidate, pricingConflict: null }],
    missingPriceImport.candidates,
  );
  assert.equal(preserved[0].pricing, "$18/year");
  assert.equal(preserved[0].pricingConflict, null);
});

test("evaluateCandidateBudgetFit rejects lower-bound, starting, and incomplete add-on pricing as UNKNOWN while preserving exact amounts", () => {
  assert.equal(
    evaluateCandidateBudgetFit("From $9.99/year, pro tier extra", HARD_CEILING).status,
    "UNKNOWN",
  );
  assert.equal(
    evaluateCandidateBudgetFit("$25/year + mandatory fees", HARD_CEILING).status,
    "UNKNOWN",
  );
  assert.equal(
    evaluateCandidateBudgetFit("Starting at $12/year (base plan)", HARD_CEILING).status,
    "UNKNOWN",
  );
  assert.equal(
    evaluateCandidateBudgetFit("$20/year + required upgrade for vector export", HARD_CEILING).status,
    "UNKNOWN",
  );

  // Preserve exact Round 3 behaviors
  assert.equal(evaluateCandidateBudgetFit("$2.50/month", HARD_CEILING).status, "WITHIN_CEILING");
  assert.equal(evaluateCandidateBudgetFit("$2.51/month", HARD_CEILING).status, "EXCEEDS_CEILING");
  assert.equal(evaluateCandidateBudgetFit("€15/year", HARD_CEILING).status, "UNKNOWN");
  assert.equal(evaluateCandidateBudgetFit("$30 once", HARD_CEILING).status, "UNKNOWN");
  assert.equal(evaluateCandidateBudgetFit("Free", HARD_CEILING).status, "WITHIN_CEILING");
});

test("generic placeholder evidence cannot substantiate UNMET dealbreakers or promote cells to COMPLETE_MATCH", () => {
  const weakUnmetCandidate: AlternativeCandidate = {
    id: "cand-weak-unmet",
    name: "SketchBox",
    kind: "EXISTING_PRODUCT",
    url: "https://example.org/sketchbox",
    pricing: "$15/year",
    pricingSource: "DOCUMENTED",
    summary: null,
    assessments: [
      {
        requirementKey: "REQ-1",
        status: "UNMET",
        source: "DOCUMENTED",
        evidence: "See product website",
        sourceUrl: "https://example.org/sketchbox",
        uncertainty: null,
      },
      ...MUST_REQS.slice(1).map((r) => ({
        requirementKey: r.key,
        status: "MET" as const,
        source: "DOCUMENTED" as const,
        evidence: "Official docs detail full SVG layer preservation and offline local files.",
        sourceUrl: "https://example.org/sketchbox/docs",
        uncertainty: null,
      })),
    ],
  };

  assert.equal(isCellSubstantiated(weakUnmetCandidate.assessments[0]), false);
  const [weakScore] = rankAlternativeCandidates([weakUnmetCandidate], MUST_REQS, {
    budgetText: HARD_CEILING,
    description: BASE_DESCRIPTION,
  });
  assert.notEqual(weakScore.outcome, "DEALBREAKER_FAILED");
  assert.deepEqual(weakScore.unmetMustKeys, []);

  // Flipping Verification Level alone with generic evidence + contradictory uncertainty MUST NOT reach COMPLETE_MATCH
  const flippedOnly: AlternativeCandidate = {
    id: "cand-flipped",
    name: "VectorPad",
    kind: "EXISTING_PRODUCT",
    url: "https://example.org/vectorpad",
    pricing: "$20/year",
    pricingSource: "DOCUMENTED",
    summary: null,
    assessments: MUST_REQS.map((r) => ({
      requirementKey: r.key,
      status: "MET",
      source: "REQUESTER_CONFIRMED",
      evidence: "See product website",
      sourceUrl: "https://example.org/vectorpad",
      uncertainty: "Needs hands-on confirmation",
      handsOnNotes: null,
    })),
  };

  assert.equal(isCellHumanVerified(flippedOnly.assessments[0]), false);
  const [flippedScore] = rankAlternativeCandidates([flippedOnly], MUST_REQS, {
    budgetText: HARD_CEILING,
    description: BASE_DESCRIPTION,
  });
  assert.notEqual(flippedScore.outcome, "COMPLETE_MATCH");
  assert.equal(flippedScore.verifiedMustMet, 0);
});

test("hands-on verification reaches COMPLETE_MATCH with real notes, goes stale on platform/scenario change, and survives cosmetic title edits", () => {
  const verifiedCandidate: AlternativeCandidate = {
    id: "cand-verified",
    name: "VectorPad",
    kind: "EXISTING_PRODUCT",
    url: "https://example.org/vectorpad",
    pricing: "$20/year",
    pricingSource: "DOCUMENTED",
    summary: null,
    assessments: MUST_REQS.map((r) => ({
      requirementKey: r.key,
      status: "MET",
      source: "REQUESTER_CONFIRMED",
      evidence: "Official docs list native editing and local export.",
      handsOnNotes: "Opened multi-layer sample locally, edited paths, saved and reopened cleanly.",
      sourceUrl: "https://example.org/vectorpad/docs",
      uncertainty: null,
      verifiedContextKey: computeVerificationContextKey({
        description: BASE_DESCRIPTION,
        requirementTitle: r.title,
      }),
    })),
  };

  const [verifiedScore] = rankAlternativeCandidates([verifiedCandidate], MUST_REQS, {
    budgetText: HARD_CEILING,
    description: BASE_DESCRIPTION,
  });
  assert.equal(verifiedScore.outcome, "COMPLETE_MATCH");
  assert.equal(verifiedScore.verifiedMustMet, 3);
  assert.deepEqual(verifiedScore.staleMustKeys, []);

  // Changing platform invalidates verified checks and withholds COMPLETE_MATCH
  const changedPlatformDesc = BASE_DESCRIPTION.replace("Tablet OS with stylus", "Linux desktop workstation");
  const [platformStaleScore] = rankAlternativeCandidates([verifiedCandidate], MUST_REQS, {
    budgetText: HARD_CEILING,
    description: changedPlatformDesc,
  });
  assert.equal(platformStaleScore.staleMustKeys.length, 3);
  assert.equal(platformStaleScore.verifiedMustMet, 0);
  assert.notEqual(platformStaleScore.outcome, "COMPLETE_MATCH");
  assert.equal(
    isCellVerificationStale(
      verifiedCandidate.assessments[0],
      computeVerificationContextKey({
        description: changedPlatformDesc,
        requirementTitle: MUST_REQS[0].title,
      }),
    ),
    true,
  );

  // Changing hands-on verification scenario also invalidates verified checks
  const changedScenarioDesc = BASE_DESCRIPTION.replace(
    "Open sample multi-layer file, move group, save and reopen cleanly.",
    "Batch convert 50 complex CMYK brochures and print proof sheets.",
  );
  const [scenarioStaleScore] = rankAlternativeCandidates([verifiedCandidate], MUST_REQS, {
    budgetText: HARD_CEILING,
    description: changedScenarioDesc,
  });
  assert.equal(scenarioStaleScore.staleMustKeys.length, 3);
  assert.notEqual(scenarioStaleScore.outcome, "COMPLETE_MATCH");

  // Cosmetic project title change (description & requirements unchanged) keeps COMPLETE_MATCH intact
  const [cosmeticTitleScore] = rankAlternativeCandidates([verifiedCandidate], MUST_REQS, {
    budgetText: HARD_CEILING,
    description: BASE_DESCRIPTION,
  });
  assert.equal(cosmeticTitleScore.outcome, "COMPLETE_MATCH");
  assert.deepEqual(cosmeticTitleScore.staleMustKeys, []);
});

test("matchInternalDiscoveryProjects still surfaces description-only explicit format leads across domains", () => {
  const catalog = [
    {
      slug: "legacy-drawings",
      title: "Legacy drawings",
      description: "Need an editor that can import .afdesign archives without flattening groups.",
      tags: ["design"],
      status: "OPEN",
      voteCount: 3,
      requirementCount: 4,
      acceptedSolution: null,
    },
    {
      slug: "old-books",
      title: "Old books",
      description: "Simple offline organizer able to import .epub chapters and footnotes.",
      tags: ["reading"],
      status: "OPEN",
      voteCount: 2,
      requirementCount: 3,
      acceptedSolution: null,
    },
    {
      slug: "unrelated-tracker",
      title: "Habit tracker",
      description: "Daily checklist for personal routines and water intake.",
      tags: ["mobile-app"],
      status: "OPEN",
      voteCount: 1,
      requirementCount: 2,
      acceptedSolution: null,
    },
  ];

  const vectorMatches = matchInternalDiscoveryProjects(
    catalog,
    ".afdesign vector editor tablet offline stylus layers export svg",
    ["mobile-app"],
  );
  assert.ok(vectorMatches.some((m) => m.slug === "legacy-drawings"));
  assert.equal(vectorMatches.some((m) => m.slug === "unrelated-tracker"), false);

  const bookMatches = matchInternalDiscoveryProjects(
    catalog,
    ".epub offline chapter notebook reader footnotes export markdown",
    ["mobile-app"],
  );
  assert.ok(bookMatches.some((m) => m.slug === "old-books"));
  assert.equal(bookMatches.some((m) => m.slug === "unrelated-tracker"), false);
});

test("peekPerUserMonthlyQuota and peekPostgresWriteRateLimit inspect personal and shared caps without spending credits", async () => {
  const now = 1_750_000_000_000;
  const userId = `round4-peek-user-${Date.now()}`;

  const before = await peekPerUserMonthlyQuota({
    bucket: "ai-discovery-monthly",
    userId,
    maxRequests: 3,
    dailyAttempts: 5,
    nowMs: now,
  });
  assert.equal(before.personal.remaining, 3);
  assert.equal(before.personal.limit, 3);
  assert.equal(before.shared.limit, 5);

  // Peeking repeatedly must never consume a slot
  const beforeAgain = await peekPerUserMonthlyQuota({
    bucket: "ai-discovery-monthly",
    userId,
    maxRequests: 3,
    dailyAttempts: 5,
    nowMs: now + 1000,
  });
  assert.equal(beforeAgain.personal.remaining, 3);

  // Spend 1 credit and verify peek reflects 2 remaining + a resetAt timestamp
  const spent = await enforcePerUserMonthlyQuota({
    bucket: "ai-discovery-monthly",
    userId,
    maxRequests: 3,
    featureLabel: "AI Web Discovery",
    dailyAttempts: 5,
    nowMs: now + 2000,
  });
  assert.equal(spent.ok, true);

  const after = await peekPerUserMonthlyQuota({
    bucket: "ai-discovery-monthly",
    userId,
    maxRequests: 3,
    dailyAttempts: 5,
    nowMs: now + 3000,
  });
  assert.equal(after.personal.remaining, 2);
  assert.ok(after.personal.resetAt);

  // Test Postgres read-only peek helper filters expired timestamps accurately
  const pgResult = await peekPostgresWriteRateLimit(
    {
      writeRateLimitCounter: {
        async findUnique() {
          return {
            hitsMs: [BigInt(now - 90_000_000), BigInt(now - 10_000), BigInt(now - 5_000)],
          };
        },
      },
    },
    "test-hmac-secret",
    {
      bucket: "ai-discovery-daily",
      userId: "deployment",
      clientIp: "all",
      maxRequests: 12,
      windowMs: 86_400_000,
      nowMs: now,
    },
  );
  assert.equal(pgResult.remaining, 10);
  assert.equal(pgResult.limit, 12);
  assert.equal(pgResult.resetAtMs, now - 10_000 + 86_400_000);
});

test("findOverlappingAiConstraints and mergeOverlappingAiConstraints deduplicate redundant AI rules keeping stricter wording", () => {
  const constraints = [
    "No mandatory cloud sync",
    "No mandatory AI features, prompts, or bundled AI tools",
    "No AI features anywhere in the app (strict zero-AI)",
  ];
  const overlapping = findOverlappingAiConstraints(constraints);
  assert.equal(overlapping.length, 2);

  const merged = mergeOverlappingAiConstraints(constraints);
  assert.equal(merged.length, 2);
  assert.ok(merged.includes("No mandatory cloud sync"));
  assert.ok(merged.includes("No AI features anywhere in the app (strict zero-AI)"));
});

test("Round 4 prompt and UI wiring preserve quota state, read-only GET endpoint, and Gemini omission rules", () => {
  const discoverRoute = readFileSync(
    path.join(process.cwd(), "src/app/api/ai/discover-solutions/route.ts"),
    "utf8",
  );
  assert.match(discoverRoute, /export async function GET\(/);
  assert.match(discoverRoute, /peekPerUserMonthlyQuota/);

  const workbench = readFileSync(
    path.join(process.cwd(), "src/components/SpecBuilderWorkbench.tsx"),
    "utf8",
  );
  assert.match(workbench, /discoveryQuota=\{discoveryQuota\}/);
  assert.match(workbench, /sharedDiscoveryQuota=\{sharedDiscoveryQuota\}/);
  assert.match(workbench, /aiQuota=\{interviewQuota\}/);

  const matrix = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrix, /timeZoneName:\s*"short"/);
  assert.match(matrix, /Refresh balance/);
  assert.match(matrix, /Re-confirm under current conditions/);
  assert.match(matrix, /Keep mine/);
  assert.match(matrix, /Use imported/);

  const providers = readFileSync(
    path.join(process.cwd(), "src/lib/ai/discovery-providers.ts"),
    "utf8",
  );
  assert.match(providers, /An omission from a brief App Store listing or summary format list is NOT proof of Unmet/);
  assert.match(providers, /compound requirements/);
});

test("changing an imported claim to a hands-on source cannot reuse the documentation as a test", () => {
  const cell = makeDocumentedAssessments()[0];
  const verifiedContextKey = computeVerificationContextKey({
    requirementTitle: MUST_REQS[0].title, description: BASE_DESCRIPTION,
  });
  for (const source of ["REQUESTER_CONFIRMED", "COMMUNITY_TESTED"] as const) {
    const changed = { ...cell, source, verifiedContextKey };
    assert.equal(isCellHumanVerified(changed), false);
    assert.equal(isCellHumanVerified({ ...changed, handsOnNotes: "Edited and reopened a layered file" }), true);
  }
});

test("unresolved uncertainty blocks both positive and negative evidence", () => {
  for (const status of ["MET", "UNMET"] as const) {
    for (const uncertainty of ["Unknown whether layers survive", "Pending vendor reply", "TBD", "No evidence yet"]) {
      const cell = { ...makeDocumentedAssessments(status)[0], uncertainty };
      assert.equal(isCellSubstantiated(cell), false, uncertainty);
      assert.equal(isCellHumanVerified({ ...cell, source: "COMMUNITY_TESTED", handsOnNotes: "Opened the example file." }), false);
    }
  }
});

test("merge only exclusions implied by a stronger rule and preserve independent constraints", () => {
  const preset = "No mandatory AI features, prompts, or bundled AI tools";
  for (const pair of [[preset, "No AI"], ["No AI", preset]]) {
    assert.deepEqual(mergeOverlappingAiConstraints(pair), ["No AI"]);
  }
  for (const distinct of ["No AI training on user files", "No AI and no telemetry", "Require generative AI for diagrams"]) {
    const rules = [preset, distinct];
    assert.deepEqual(findOverlappingAiConstraints(rules), []);
    assert.deepEqual(mergeOverlappingAiConstraints(rules), rules);
  }
  const gen = "No generative AI features (not even optional)";
  assert.deepEqual(mergeOverlappingAiConstraints([preset, gen]), [preset, gen]);
  assert.deepEqual(mergeOverlappingAiConstraints([gen, gen.replace("optional", "optional or toggleable")]).length, 1);
});

test("open-ended amounts and truncated tiers cannot clear a hard cap", () => {
  for (const p of ["$15/year+", "As low as $10/year", "$15/year plus required extras", "$10/year + tax"]) {
    assert.equal(evaluateCandidateBudgetFit(p, HARD_CEILING).status, "UNKNOWN", p);
  }
  const imported = parseAlternativesImportJson(JSON.stringify({
    schemaVersion: "getreqs.alternatives.v1",
    candidates: [{ name: "Ink", pricing: "$10/year " + "basic ".repeat(17) + "or $140/year" }],
  }), MUST_REQS);
  assert.ok(imported.ok);
  assert.equal(evaluateCandidateBudgetFit(imported.candidates[0].pricing, HARD_CEILING).status, "UNKNOWN");
});
