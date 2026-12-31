import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { reviewGroundedDiscoveryAnswer } from "../src/lib/ai/grounded-citations.ts";
import {
  areCandidateIdentitiesCompatible,
  buildMatrixRequirementRefs,
  computeVerificationContextKey,
  evaluateCandidateBudgetFit,
  extractCandidateIdentityKey,
  isCellVerdictFlipped,
  isCellVerificationStale,
  mergeResearchCandidates,
  parseAlternativesImportJson,
  rankAlternativeCandidates,
  type AlternativeCandidate,
} from "../src/lib/existing-solutions.ts";
import {
  detectIdeaCategory,
  findOverlappingAiConstraints,
  mergeOverlappingAiConstraints,
} from "../src/lib/guided-interview.ts";

const REQS = buildMatrixRequirementRefs([
  { title: "Open existing vector project files (.vproj) directly with editable layers", priority: "MUST_HAVE" },
  { title: "Smooth low-latency stylus input with pressure sensitivity", priority: "MUST_HAVE" },
  { title: "Lossless import and export of SVG, PNG, and PDF files", priority: "MUST_HAVE" },
  { title: "Non-destructive layer management with reliable undo/redo", priority: "MUST_HAVE" },
  { title: "Fast startup and uncluttered workspace on target hardware", priority: "MUST_HAVE" },
  { title: "No generative AI features and no telemetry or usage tracking", priority: "MUST_HAVE" },
]);

const HARD_CEILING = "$30/year subscription (Hard ceiling)";
const SPEC_DESC = [
  "## Target Users, Platform & Problem",
  "- **Platform / device & input:** Tablet OS with stylus",
  "- **Primary task:** Edit existing vector files",
  "## Hands-On Verification Scenario",
  "Open a sample layered file, edit a curve, save and reopen cleanly.",
].join("\n");

test("candidate identity normalization distinguishes domains, App Store IDs, and GitHub repos", () => {
  assert.equal(extractCandidateIdentityKey("https://www.example.com/app"), "host:example.com");
  assert.equal(extractCandidateIdentityKey("https://example.org/different-product"), "host:example.org");
  assert.equal(
    extractCandidateIdentityKey("https://apps.apple.com/us/app/demo-vector/id363317633"),
    "appstore:363317633",
  );
  assert.equal(
    extractCandidateIdentityKey("https://apps.apple.com/gb/app/other-name/id363317633"),
    "appstore:363317633",
  );
  assert.equal(
    areCandidateIdentitiesCompatible("https://example.com/", "https://example.org/different-product"),
    false,
  );
  assert.equal(
    areCandidateIdentitiesCompatible(
      "https://apps.apple.com/us/app/a/id111",
      "https://apps.apple.com/us/app/a/id222",
    ),
    false,
  );
  assert.equal(
    areCandidateIdentitiesCompatible("https://www.example.com/a", "https://example.com/b"),
    true,
  );
});

test("mergeResearchCandidates never merges a same-name import from a different domain or transfers hands-on checks", () => {
  const ctxKey = computeVerificationContextKey({
    description: SPEC_DESC,
    requirementTitle: REQS[0].title,
  });
  const verifiedExisting: AlternativeCandidate = {
    id: "cand-context-test",
    name: "Context Test",
    kind: "EXISTING_PRODUCT",
    url: "https://example.com/",
    pricing: "$20/year",
    pricingSource: "DOCUMENTED",
    summary: "Verified product",
    assessments: [
      {
        requirementKey: "REQ-1",
        status: "MET",
        source: "REQUESTER_CONFIRMED",
        evidence: "Vendor docs confirm native file open.",
        handsOnNotes: "Opened sample .vproj locally, edited curve and text, reopened cleanly.",
        verifiedContextKey: ctxKey,
        verifiedStatus: "MET",
        verifiedIdentityKey: "host:example.com",
        sourceUrl: "https://example.com/docs",
        uncertainty: null,
      },
    ],
  };

  const differentDomainIncoming: AlternativeCandidate = {
    id: "import-context-test",
    name: "Context Test",
    kind: "EXISTING_PRODUCT",
    url: "https://example.org/different-product",
    pricing: "$20/year",
    pricingSource: "DOCUMENTED",
    summary: "Synthetic photo conversion only",
    assessments: [
      {
        requirementKey: "REQ-1",
        status: "MET",
        source: "DOCUMENTED",
        evidence: "See product website",
        sourceUrl: "https://example.org/docs",
        uncertainty: "Needs hands-on confirmation",
      },
    ],
  };

  const merged = mergeResearchCandidates([verifiedExisting], [differentDomainIncoming]);
  assert.equal(merged.length, 2);

  // Original verified candidate stays bound to example.com with its 1/6 confirmation intact
  assert.equal(merged[0].url, "https://example.com/");
  const [origScore, newScore] = rankAlternativeCandidates(merged, REQS, {
    budgetText: HARD_CEILING,
    description: SPEC_DESC,
  });
  assert.equal(origScore.candidate.url, "https://example.com/");
  assert.equal(origScore.verifiedMustMet, 1);

  // Different-domain import stays separate with 0 verified and an explicit identity note
  assert.equal(newScore.candidate.url, "https://example.org/different-product");
  assert.equal(newScore.verifiedMustMet, 0);
  assert.match(newScore.candidate.identityNote ?? "", /Kept separate/);
});

test("flipping a verified cell status from MET to UNMET marks it stale and withholds DEALBREAKER_FAILED until confirmed", () => {
  const ctxKey = computeVerificationContextKey({
    description: SPEC_DESC,
    requirementTitle: REQS[0].title,
  });
  const baseCandidate: AlternativeCandidate = {
    id: "cand-flip",
    name: "VectorSuite",
    kind: "EXISTING_PRODUCT",
    url: "https://example.com/vectorsuite",
    pricing: "$20/year",
    pricingSource: "DOCUMENTED",
    summary: null,
    assessments: [
      {
        requirementKey: "REQ-1",
        status: "MET",
        source: "REQUESTER_CONFIRMED",
        evidence: "Official docs mention .vproj.",
        handsOnNotes: "Opened layered sample file, edited curve and text, reopened cleanly.",
        verifiedContextKey: ctxKey,
        verifiedStatus: "MET",
        verifiedIdentityKey: "host:example.com",
        sourceUrl: "https://example.com/docs",
        uncertainty: null,
      },
    ],
  };

  // Flipped status with old positive observation -> stale, 0 verified, NOT DEALBREAKER_FAILED
  const flipped: AlternativeCandidate = {
    ...baseCandidate,
    assessments: [
      {
        ...baseCandidate.assessments[0],
        status: "UNMET",
      },
    ],
  };
  assert.equal(isCellVerdictFlipped(flipped.assessments[0]), true);
  assert.equal(
    isCellVerificationStale(flipped.assessments[0], ctxKey, { candidateUrl: flipped.url }),
    true,
  );
  const [flippedScore] = rankAlternativeCandidates([flipped], REQS, {
    budgetText: HARD_CEILING,
    description: SPEC_DESC,
  });
  assert.equal(flippedScore.verifiedMustMet, 0);
  assert.equal(flippedScore.mustUnmet, 0);
  assert.deepEqual(flippedScore.staleMustKeys, ["REQ-1"]);
  assert.notEqual(flippedScore.outcome, "DEALBREAKER_FAILED");

  // Once user explicitly updates observation and confirms UNMET -> DEALBREAKER_FAILED applies
  const confirmedUnmet: AlternativeCandidate = {
    ...flipped,
    assessments: [
      {
        ...flipped.assessments[0],
        handsOnNotes: "Tested sample .vproj; app refused to open file and showed unsupported error.",
        verifiedStatus: "UNMET",
      },
    ],
  };
  const [confirmedScore] = rankAlternativeCandidates([confirmedUnmet], REQS, {
    budgetText: HARD_CEILING,
    description: SPEC_DESC,
  });
  assert.equal(confirmedScore.mustUnmet, 1);
  assert.equal(confirmedScore.outcome, "DEALBREAKER_FAILED");

  // Changing candidate URL manually to another domain also invalidates verified check
  const changedUrl: AlternativeCandidate = {
    ...baseCandidate,
    url: "https://othervendor.example.org/app",
  };
  assert.equal(
    isCellVerificationStale(changedUrl.assessments[0], ctxKey, { candidateUrl: changedUrl.url }),
    true,
  );
});

test("reviewGroundedDiscoveryAnswer catches uncited passes, export-only, GPU/startup, strict AI/telemetry, malformed tags, and speculative publishers", () => {
  const line1 = "DemoApp (by GuessedVendor / OtherCorp or official developer)";
  const line2 = "Plan & Price: Plan & Price: Unknown";
  const line3 = "- REQ-1 (MUST): Met - Official docs confirm direct opening of .vproj files with editable layers.";
  const line4 = "- REQ-2 (MUST): Met - Official docs list stylus support for drawing.";
  const line5 = "- REQ-3 (MUST): Met - Official specifications confirm vector SVG, PDF, and PNG exports.";
  const line6 = "- REQ-4 (Met): Met - Features layer groups and masks without flattening.";
  const line7 = "- REQ-5 (MUST): Met - Uses GPU Metal acceleration for rapid rendering on complex artwork.";
  const line8 = "- REQ-6 (MUST): Met - Local-first workspace with no generative AI prompts or telemetry.";
  const line9 = "- REQ-6 (Unknown): Unknown - Lists standard formats [1.1.7 for comparison], cannot directly open native archives.";

  const text = [line1, line2, line3, line4, line5, line6, line7, line8].join("\n");
  const pos = (needle: string) => {
    const start = Buffer.byteLength(text.slice(0, text.indexOf(needle)), "utf8");
    return { startIndex: start, endIndex: start + Buffer.byteLength(needle, "utf8"), text: needle };
  };

  const review = reviewGroundedDiscoveryAnswer(
    {
      text,
      sources: [
        { title: "demoapp.example/docs", uri: "https://demoapp.example/docs" },
        { title: "apps.apple.com", uri: "https://apps.apple.com/us/app/demoapp/id12345" },
      ],
      supports: [
        { ...pos("Official docs confirm direct opening of .vproj files with editable layers."), sourceIndices: [0] },
        { ...pos("Official docs list stylus support for drawing."), sourceIndices: [0] },
        { ...pos("Official specifications confirm vector SVG, PDF, and PNG exports."), sourceIndices: [0] },
        { ...pos("Features layer groups and masks without flattening."), sourceIndices: [1] },
        { ...pos("Uses GPU Metal acceleration for rapid rendering on complex artwork."), sourceIndices: [1] },
        // Deliberately NO support segment for line8 (REQ-6 uncited Met!)
      ],
    },
    REQS,
  );

  assert.equal(review.products.length, 1);
  const prod = review.products[0];
  assert.equal(prod.productName, "DemoApp");
  assert.equal(prod.planAndPrice, "Unknown");
  assert.ok(prod.productWarnings.some((w) => /speculative publisher/i.test(w)));
  assert.ok(prod.productWarnings.some((w) => /duplicated 'Plan & Price:'/i.test(w)));

  const byKey = new Map(prod.requirements.map((r) => [r.requirementKey, r]));
  // REQ-1 is directly cited & specific -> stays Met
  assert.equal(byKey.get("REQ-1")?.reviewedStatus, "Met");
  assert.equal(byKey.get("REQ-1")?.downgraded, false);
  // REQ-2 asks for low-latency + pressure, explanation lacks both -> downgraded to Unknown
  assert.equal(byKey.get("REQ-2")?.reviewedStatus, "Unknown");
  assert.equal(byKey.get("REQ-2")?.downgraded, true);
  // REQ-3 asks for lossless import+export, explanation cites export only -> downgraded to Unknown
  assert.equal(byKey.get("REQ-3")?.reviewedStatus, "Unknown");
  assert.ok(byKey.get("REQ-3")?.warnings.some((w) => /export(?:\/write)? only/i.test(w)));
  // REQ-4 had corrupted `(Met)` priority AND omitted undo/redo -> bound to MUST and downgraded
  assert.equal(byKey.get("REQ-4")?.specPriority, "MUST");
  assert.equal(byKey.get("REQ-4")?.reviewedStatus, "Unknown");
  assert.ok(byKey.get("REQ-4")?.warnings.some((w) => /priority slot/i.test(w)));
  assert.ok(byKey.get("REQ-4")?.warnings.some((w) => /undo\/redo/i.test(w)));
  // REQ-5 asks for fast startup / uncluttered UI -> downgraded to Unknown despite Metal citation
  assert.equal(byKey.get("REQ-5")?.reviewedStatus, "Unknown");
  // REQ-6 had zero citations -> downgraded to Unknown
  assert.equal(byKey.get("REQ-6")?.reviewedStatus, "Unknown");
  assert.ok(byKey.get("REQ-6")?.warnings.some((w) => /No direct Google Search source/i.test(w)));

  // Also test malformed bracket & contradiction warning inside Unknown
  const malformedReview = reviewGroundedDiscoveryAnswer(
    {
      text: ["OtherApp", "Plan & Price: Unknown", line9].join("\n"),
      sources: [],
      supports: [],
    },
    REQS,
  );
  const req6Warn = malformedReview.products[0].requirements[0].warnings;
  assert.ok(req6Warn.some((w) => /malformed non-source reference/i.test(w)));
  assert.ok(req6Warn.some((w) => /direct limitation/i.test(w)));
});

test("evaluateCandidateBudgetFit treats setup fees, intro-only periods, and unknown free-vs-paid tiers as UNKNOWN", () => {
  for (const ambiguous of [
    "$20/year plus setup fee",
    "$20/year for first year only",
    "$20/year for the first month only",
    "Free tier, Pro $120/year",
    "Free plan available; Pro $59.99/year",
    "$15/year introductory price",
  ]) {
    assert.equal(evaluateCandidateBudgetFit(ambiguous, HARD_CEILING).status, "UNKNOWN", ambiguous);
  }

  // Exact comparable prices & trials remain intact
  assert.equal(evaluateCandidateBudgetFit("7 days free then $12/month", HARD_CEILING).status, "EXCEEDS_CEILING");
  assert.equal(evaluateCandidateBudgetFit("$9.99 per month", HARD_CEILING).status, "EXCEEDS_CEILING");
  assert.equal(evaluateCandidateBudgetFit("$2.50/month", HARD_CEILING).status, "WITHIN_CEILING");
  assert.equal(evaluateCandidateBudgetFit("Free", HARD_CEILING).status, "WITHIN_CEILING");
});

test("findOverlappingAiConstraints detects long custom AI bans alongside preset while preserving independent rules", () => {
  const longCustomBan =
    "No AI drawing assistants or prompts. No generative AI anywhere in the app, including optional features and paid add-ons.";
  const genPreset = "No generative AI features (not even optional or toggleable)";
  const telemetryRule = "No telemetry or usage tracking";
  const accountRule = "No mandatory account sign-in";

  const combined = [longCustomBan, genPreset, telemetryRule, accountRule];
  const overlapping = findOverlappingAiConstraints(combined);
  assert.equal(overlapping.length, 2);

  const merged = mergeOverlappingAiConstraints(combined);
  assert.deepEqual(merged, [longCustomBan, telemetryRule, accountRule]);

  // Order-independence: preset first still keeps the stricter long custom ban
  assert.deepEqual(mergeOverlappingAiConstraints([genPreset, longCustomBan, telemetryRule]), [
    longCustomBan,
    telemetryRule,
  ]);

  // Independent topics remain strictly separate
  const distinctWithAi = [
    genPreset,
    "No AI training on user files",
    "No AI and no telemetry",
    "Require generative AI for auto-tagging",
  ];
  assert.deepEqual(findOverlappingAiConstraints(distinctWithAi), []);
});

test("Round 5 UI & prompt wiring includes tab-focus quota sync, verdict-flip recovery, lifted discovery result, and review display", () => {
  const matrix = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrix, /visibilitychange/);
  assert.match(matrix, /Revert to/);
  assert.match(matrix, /requirements=\{groundedDiscovery\.requirementsSnapshot\}/);
  assert.match(matrix, /isCellVerdictFlipped/);
  assert.match(matrix, /specChangedSinceSearch/);

  const workbench = readFileSync(
    path.join(process.cwd(), "src/components/SpecBuilderWorkbench.tsx"),
    "utf8",
  );
  assert.match(workbench, /groundedDiscovery=\{groundedDiscovery\}/);
  assert.match(workbench, /onChangeGroundedDiscovery=\{setGroundedDiscovery\}/);

  const groundedUi = readFileSync(
    path.join(process.cwd(), "src/components/GroundedSearchResult.tsx"),
    "utf8",
  );
  assert.match(groundedUi, /reviewGroundedDiscoveryAnswer/);
  assert.match(groundedUi, /GetReqs Claim Review/);

  const providers = readFileSync(
    path.join(process.cwd(), "src/lib/ai/discovery-providers.ts"),
    "utf8",
  );
  assert.match(providers, /NEVER add guessed, uncertain, or slash-separated/);
  assert.match(providers, /NEVER duplicate 'Plan & Price:' twice/);
  assert.match(providers, /NEVER put Met, Partial, Unmet, or Unknown inside the parentheses/);
});

test("adversarial unseen-domain checks: built-in hard-ceiling chips, tax/discount/approx prices, ambiguous URL-less merges, and multi-domain claim review", () => {
  // 1. Built-in PRICING_CHIPS used as Hard Ceilings must parse and enforce properly!
  assert.equal(
    evaluateCandidateBudgetFit("$120/year", "Free / open-source (hard ceiling — do not exceed)").status,
    "EXCEEDS_CEILING",
  );
  assert.equal(
    evaluateCandidateBudgetFit("Free", "Free / open-source (hard ceiling — do not exceed)").status,
    "WITHIN_CEILING",
  );
  assert.equal(
    evaluateCandidateBudgetFit("$50 one-time", "One-time purchase under $30 (hard ceiling — do not exceed)").status,
    "EXCEEDS_CEILING",
  );
  assert.equal(
    evaluateCandidateBudgetFit("$25 one-time", "One-time purchase under $30 (hard ceiling — do not exceed)").status,
    "WITHIN_CEILING",
  );

  // 2. Unseen tax-excluded, approximate, discounted, and personal-only prices stay UNKNOWN
  for (const tricky of [
    "$29/year (excludes VAT)",
    "$25/year before tax",
    "~$20/year",
    "Around $25/year",
    "$20/year student discount",
    "$19/year promo",
    "Free for personal use; $99/year commercial",
  ]) {
    assert.equal(evaluateCandidateBudgetFit(tricky, HARD_CEILING).status, "UNKNOWN", tricky);
  }

  // 3. Same JSON import with two same-name products on distinct domains preserves BOTH;
  //    subsequent URL-less import does not silently guess which one to overwrite.
  const dualJson = parseAlternativesImportJson(
    JSON.stringify({
      schemaVersion: "getreqs.alternatives.v1",
      candidates: [
        { name: "Spark", url: "https://sparkmailapp.com", pricing: "$60/year", assessments: [] },
        { name: "Spark", url: "https://spark.apache.org", pricing: "Free", assessments: [] },
      ],
    }),
    REQS,
  );
  assert.equal(dualJson.ok, true);
  if (!dualJson.ok) return;
  assert.equal(dualJson.candidates.length, 2);

  const afterAmbiguousImport = mergeResearchCandidates(dualJson.candidates, [
    {
      id: "import-spark-no-url",
      name: "Spark",
      kind: "EXISTING_PRODUCT",
      url: null,
      pricing: "$10/year",
      pricingSource: "DOCUMENTED",
      summary: "Ambiguous update without URL",
      assessments: [],
    },
  ]);
  assert.equal(afterAmbiguousImport.length, 3);
  assert.equal(afterAmbiguousImport[0].pricing, "$60/year");
  assert.equal(afterAmbiguousImport[1].pricing, "Free");
  assert.match(afterAmbiguousImport[2].identityNote ?? "", /omitted a website URL/);

  // 4. Unseen domain (desktop audio / academic reference manager):
  //    - Desktop audio tool does NOT misroute to mobile/Apple Pencil category
  assert.equal(detectIdeaCategory("Offline audio VST3 synth host for Linux desktop"), "general");

  //    - Markdown-formatted Gemini answer in an unseen domain (BibTeX / CalDAV / QFX)
  //      catches missing file extension, missing format from list, one-way read/write,
  //      subjective "instant search", and third-party pricing source!
  const unseenReqs = buildMatrixRequirementRefs([
    { title: "Read and write .bib BibTeX and RIS files natively", priority: "MUST_HAVE" },
    { title: "Import .qfx bank statements and export CSV and JSON", priority: "MUST_HAVE" },
    { title: "Instant search across 50,000 notes with minimal UI", priority: "MUST_HAVE" },
  ]);
  const u1 = "1. **PaperVault**";
  const u2 = "**Plan & Price:** $15/year";
  const u3 = "- **REQ-1 (MUST):** Met - Official docs confirm writing BibTeX files.";
  const u4 = "- **REQ-2 (MUST):** Met - Supports CSV export and bank imports.";
  const u5 = "- **REQ-3 (MUST):** Met - Indexed SQLite backend designed for instant search.";
  const uText = [u1, u2, u3, u4, u5].join("\n");
  const uPos = (needle: string) => {
    const start = Buffer.byteLength(uText.slice(0, uText.indexOf(needle)), "utf8");
    return { startIndex: start, endIndex: start + Buffer.byteLength(needle, "utf8"), text: needle };
  };
  const uReview = reviewGroundedDiscoveryAnswer(
    {
      text: uText,
      sources: [
        { title: "papervault.app", uri: "https://papervault.app/docs" },
        { title: "softwareblog-reviews.example", uri: "https://softwareblog-reviews.example/papervault" },
      ],
      supports: [
        { ...uPos("$15/year"), sourceIndices: [1] }, // third-party blog pricing!
        { ...uPos("Official docs confirm writing BibTeX files."), sourceIndices: [0] },
        { ...uPos("Supports CSV export and bank imports."), sourceIndices: [0] },
        { ...uPos("Indexed SQLite backend designed for instant search."), sourceIndices: [0] },
      ],
    },
    unseenReqs,
  );
  assert.equal(uReview.products.length, 1);
  assert.equal(uReview.products[0].productName, "PaperVault");
  assert.ok(uReview.products[0].productWarnings.some((w) => /third-party source/i.test(w)));
  const uByKey = new Map(uReview.products[0].requirements.map((r) => [r.requirementKey, r]));
  // REQ-1: write-only (missing read) AND missing .bib extension / RIS
  assert.equal(uByKey.get("REQ-1")?.reviewedStatus, "Unknown");
  // REQ-2: missing .qfx extension AND missing JSON format
  assert.equal(uByKey.get("REQ-2")?.reviewedStatus, "Unknown");
  assert.ok(uByKey.get("REQ-2")?.warnings.some((w) => /\.qfx/i.test(w)));
  assert.ok(uByKey.get("REQ-2")?.warnings.some((w) => /JSON/i.test(w)));
  // REQ-3: subjective / benchmark "instant search" & "minimal UI"
  assert.equal(uByKey.get("REQ-3")?.reviewedStatus, "Unknown");
});
