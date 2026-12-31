import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { loadAiDiscoveryConfig } from "../src/lib/ai/discovery-config.ts";
import {
  buildDiscoveryUserPrompt,
  createDiscoveryProviderAdapter,
} from "../src/lib/ai/discovery-providers.ts";
import { discoverExternalAlternativeSolutions } from "../src/lib/ai/discovery-service.ts";
import { loadConfig } from "../src/lib/config.ts";
import {
  buildAlternativesResearchPrompt,
  buildInternalCatalogQuery,
  buildMatrixRequirementRefs,
  evaluateCandidateBudgetFit,
  extractDiscoveryTerms,
  isCellSubstantiated,
  isCellUntouched,
  matchInternalDiscoveryProjects,
  rankAlternativeCandidates,
  scoreAlternativeCandidate,
  type AlternativeCandidate,
} from "../src/lib/existing-solutions.ts";
import {
  createInitialInterviewAnswers,
  synthesizeInterviewSpec,
} from "../src/lib/guided-interview.ts";

describe("Round 3 High: Claimed coverage vs. verified fit and hard price ceiling enforcement", () => {
  const reqs = buildMatrixRequirementRefs([
    { title: "Pressure-sensitive stylus drawing", priority: "MUST_HAVE" },
    { title: "Vector path and shape tools", priority: "MUST_HAVE" },
    { title: "Export SVG and PDF", priority: "MUST_HAVE" },
    { title: "Responsive workspace", priority: "MUST_HAVE" },
    { title: "Open layered .afdesign files directly", priority: "MUST_HAVE" },
    { title: "No generative AI features", priority: "MUST_HAVE" },
  ]);

  it("refuses COMPLETE_MATCH for a synthetic converter with six unverified MET assertions", () => {
    const unverifiedConverter: AlternativeCandidate = {
      id: "synth-conv",
      name: "BlankClaimConverter",
      kind: "EXISTING_PRODUCT",
      url: "https://example.org/converter",
      pricing: "$120/year",
      summary: "Synthetic converter fixture with blank MET claims",
      assessments: reqs.map((r) => ({
        requirementKey: r.key,
        status: "MET",
        source: "DOCUMENTED",
        evidence: null,
        sourceUrl: null,
        uncertainty: "Unverified",
      })),
    };

    const scoreNoBudget = scoreAlternativeCandidate(unverifiedConverter, reqs);
    assert.equal(scoreNoBudget.mustMet, 6);
    assert.equal(scoreNoBudget.verifiedMustMet, 0);
    assert.equal(scoreNoBudget.documentedMustMet, 0);
    assert.equal(scoreNoBudget.unverifiedMustMet, 6);
    assert.equal(scoreNoBudget.outcome, "NEEDS_VERIFICATION");

    // With a $30/year hard ceiling, $120/year explicitly disqualifies the plan
    const scoreHardCeiling = scoreAlternativeCandidate(unverifiedConverter, reqs, {
      budgetText: "$30/year (hard ceiling — do not exceed)",
    });
    assert.equal(scoreHardCeiling.budgetEvaluation.status, "EXCEEDS_CEILING");
    assert.equal(scoreHardCeiling.outcome, "DEALBREAKER_FAILED");
  });

  it("distinguishes documented-only match from human-verified complete match and keeps flexible targets advisory", () => {
    const documentedControl: AlternativeCandidate = {
      id: "doc-affordable",
      name: "DocControlApp",
      kind: "EXISTING_PRODUCT",
      url: "https://example.org/doccontrol",
      pricing: "$24/year",
      summary: "Positive affordable control with documented sources",
      assessments: reqs.map((r) => ({
        requirementKey: r.key,
        status: "MET",
        source: "DOCUMENTED",
        evidence: "Official vendor docs confirm this feature on target OS.",
        sourceUrl: "https://example.org/doccontrol/docs",
        uncertainty: null,
      })),
    };

    const docScore = scoreAlternativeCandidate(documentedControl, reqs, {
      budgetText: "$30/year (hard ceiling — do not exceed)",
    });
    assert.equal(docScore.budgetEvaluation.status, "WITHIN_CEILING");
    assert.equal(docScore.documentedMustMet, 6);
    assert.equal(docScore.verifiedMustMet, 0);
    assert.equal(docScore.outcome, "DOCUMENTED_MATCH");

    // Ambiguous currency/cadence leaves budget fit UNKNOWN (does not falsely disqualify)
    const ambigBudget = evaluateCandidateBudgetFit("€29 one-time", "$30/year (hard ceiling)");
    assert.equal(ambigBudget.status, "UNKNOWN");

    // Monthly normalized against annual hard ceiling ($14.99/mo = $179.88/yr > $30/yr)
    const monthlyExceeds = evaluateCandidateBudgetFit("$14.99/month", "$30/year (hard ceiling)");
    assert.equal(monthlyExceeds.status, "EXCEEDS_CEILING");

    // Flexible target stays advisory even when candidate costs more
    const flexibleTarget = evaluateCandidateBudgetFit("$59.99/year", "$30/year (target — flexible)");
    assert.equal(flexibleTarget.status, "ADVISORY");

    // Untouched UNKNOWN cells are marked untouched so UI does not label them "Doc"
    assert.equal(
      isCellUntouched({
        requirementKey: "REQ-1",
        status: "UNKNOWN",
        source: "DOCUMENTED",
        evidence: null,
        sourceUrl: null,
        uncertainty: "Not yet evaluated against this requirement.",
      }),
      true,
    );
    assert.equal(
      isCellSubstantiated({
        requirementKey: "REQ-1",
        status: "MET",
        source: "DOCUMENTED",
        evidence: "Official manual confirms direct editing.",
        sourceUrl: "https://example.org/docs",
        uncertainty: null,
      }),
      true,
    );

    // Positive documented control outranks unverified fixture
    const ranked = rankAlternativeCandidates(
      [
        {
          id: "unverified",
          name: "UnverifiedApp",
          kind: "EXISTING_PRODUCT",
          url: null,
          pricing: "$10/year",
          summary: null,
          assessments: reqs.map((r) => ({
            requirementKey: r.key,
            status: "MET",
            source: "DOCUMENTED",
            evidence: "",
            sourceUrl: null,
            uncertainty: "Unverified",
          })),
        },
        documentedControl,
      ],
      reqs,
      { budgetText: "$30/year (hard ceiling)" },
    );
    assert.equal(ranked[0]?.candidate.name, "DocControlApp");
  });
});

describe("Round 3 Medium: Order-invariant catalog retrieval across file extensions & domains", () => {
  it("preserves late file-extension requirements (.afdesign, .epub) regardless of requirement order and blocks umbrella-only matches", () => {
    const reqsOriginal = [
      { title: "Smooth low-latency stylus input with pressure sensitivity and tilt curves", priority: "MUST_HAVE" as const },
      { title: "Clean vector path editing with bezier handles and non-destructive undo history", priority: "MUST_HAVE" as const },
      { title: "Export high-resolution PNG images and crisp print documents reliably", priority: "MUST_HAVE" as const },
      { title: "Fast startup and uncluttered drawing workspace for everyday sessions", priority: "MUST_HAVE" as const },
      { title: "Open existing Affinity Designer (.afdesign) files directly retaining editable layers", priority: "MUST_HAVE" as const },
      { title: "Strict offline workflow with zero generative prompts or tracking", priority: "MUST_HAVE" as const },
    ];
    const reqsReordered = [reqsOriginal[4], ...reqsOriginal.slice(0, 4), reqsOriginal[5]];

    const catalog = [
      {
        slug: "running-log",
        title: "Daily marathon running log and pace tracker",
        description: "Track outdoor runs, splits, and shoe mileage.",
        status: "OPEN",
        tags: ["mobile-app", "fitness"],
        voteCount: 20,
        requirementCount: 4,
        acceptedSolution: null,
      },
      {
        slug: "afdesign-importer",
        title: "Editable Affinity (.afdesign) layer inspector and importer",
        description: "Opens layered .afdesign documents with editable curves and text.",
        status: "OPEN",
        tags: ["creative-tools", "affinity"],
        voteCount: 3,
        requirementCount: 4,
        acceptedSolution: null,
      },
      {
        slug: "tablet-vector",
        title: "Vector illustration studio with stylus pressure curves",
        description: "Responsive bezier drawing workspace for tablet illustrators.",
        status: "OPEN",
        tags: ["creative-tools", "mobile-app"],
        voteCount: 5,
        requirementCount: 5,
        acceptedSolution: null,
      },
    ];

    const q1 = buildInternalCatalogQuery({
      title: "Low-cost vector graphics drawing app",
      description: "Need reliable stylus drawing and file editing.",
      requirements: reqsOriginal,
    });
    const q2 = buildInternalCatalogQuery({
      title: "Low-cost vector graphics drawing app",
      description: "Need reliable stylus drawing and file editing.",
      requirements: reqsReordered,
    });

    assert.match(q1, /\bafdesign\b/);
    assert.match(q1, /\baffinity\b/);
    const matches1 = matchInternalDiscoveryProjects(catalog, q1, ["mobile-app", "creative-tools"]);
    const matches2 = matchInternalDiscoveryProjects(catalog, q2, ["mobile-app", "creative-tools"]);
    assert.ok(matches1.some((m) => m.slug === "afdesign-importer"));
    assert.ok(matches2.some((m) => m.slug === "afdesign-importer"));
    assert.equal(
      matches1.some((m) => m.slug === "running-log"),
      false,
      "A lone umbrella tag (#mobile-app) must not match an unrelated running log",
    );

    // Transfer check: second domain (writing organizer with late .epub / Scrivener requirement)
    const writingQuery = buildInternalCatalogQuery({
      title: "Quiet offline manuscript organizer",
      description: "Distraction-free book drafting workspace.",
      requirements: [
        { title: "Fast full-text search across long draft scenes", priority: "MUST_HAVE" },
        { title: "Drag-and-drop chapter reordering with notes sidebar", priority: "MUST_HAVE" },
        { title: "Clean typography controls and keyboard shortcuts", priority: "MUST_HAVE" },
        { title: "Import legacy Scrivener folders and export valid .epub books", priority: "MUST_HAVE" },
      ],
    });
    assert.match(writingQuery, /\bepub\b/);
    assert.match(writingQuery, /\bscrivener\b/);
  });
});

describe("Round 3 Medium: Rejected-with-reason separation, prompt discipline, copy fallback & interview polish", () => {
  it("separates rejected candidates (with reason) from prior reference tools in both research and AI prompts", async () => {
    const research = buildAlternativesResearchPrompt({
      title: "Offline writing organizer",
      description: "Book drafting without AI.",
      deliverable: "Desktop app",
      requirements: [{ key: "REQ-1", title: "Local Markdown folders", priority: "MUST_HAVE" }],
      existingCandidateNames: ["RefToolA", "BadConverter"],
      rejectedCandidates: [{ name: "BadConverter", reason: "Conversion-only; lacks authoring" }],
    });
    assert.match(research, /Prior reference tools.*RefToolA/);
    assert.doesNotMatch(research, /Prior reference tools.*BadConverter/);
    assert.match(research, /Explicitly rejected by requester.*BadConverter \(Conversion-only; lacks authoring\)/);

    const outbound = buildDiscoveryUserPrompt({
      title: "Offline writing organizer",
      description: "Book drafting without AI.",
      deliverable: "Desktop app",
      tags: ["writing"],
      requirements: [{ key: "REQ-1", title: "Local Markdown folders", priority: "MUST_HAVE" }],
      existingCandidateNames: ["RefToolA", "BadConverter"],
      rejectedCandidates: [{ name: "BadConverter", reason: "Conversion-only" }],
    });
    assert.match(outbound, /Prior reference tools.*RefToolA/);
    assert.match(outbound, /Explicitly rejected by requester.*BadConverter \(Conversion-only\)/);

    // Verify service forwards rejectedCandidates and Gemini system prompt requires single price line, reasons & official negatives
    let seenSystem = "";
    let seenUser = "";
    const env = {
      AI_SPEC_PROVIDER: "gemini",
      GEMINI_API_KEY: "fixture",
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "gemini-grounding",
    };
    const res = await discoverExternalAlternativeSolutions({
      config: loadConfig({ PLATFORM_MODE: "hosted", APP_URL: "https://example.org" }),
      aiConfig: loadAiAssistConfig(env),
      discoveryConfig: loadAiDiscoveryConfig(env),
      user: {
        id: "pro",
        email: "test@example.org",
        emailVerified: new Date(),
        role: "USER",
        accountTier: "PRO",
        hasActiveProSubscription: true,
        hasActiveOfficialSubscription: false,
      },
      rawBody: {
        title: "Offline writing organizer",
        description: "Quiet drafting tool.",
        deliverable: "Desktop app",
        visibility: "PUBLIC",
        requirements: [{ title: "Local Markdown folders", priority: "MUST_HAVE" }],
        existingCandidateNames: ["RefToolA"],
        rejectedCandidates: [{ name: "BadConverter", reason: "No nested chapters" }],
      },
      adapter: createDiscoveryProviderAdapter(async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as {
          systemInstruction?: { parts?: Array<{ text?: string }> };
          contents?: Array<{ parts?: Array<{ text?: string }> }>;
        };
        seenSystem = body.systemInstruction?.parts?.[0]?.text ?? "";
        seenUser = body.contents?.[0]?.parts?.[0]?.text ?? "";
        const text = "DraftPad supports local Markdown folders (REQ-1: Met — vendor docs confirm).";
        return Response.json({
          candidates: [
            {
              finishReason: "STOP",
              content: { parts: [{ text }] },
              groundingMetadata: {
                webSearchQueries: ["offline markdown book organizer"],
                searchEntryPoint: { renderedContent: '<a href="https://www.google.com/search?q=DraftPad">DraftPad</a>' },
                groundingChunks: [{ web: { uri: "https://example.org/draftpad", title: "DraftPad" } }],
                groundingSupports: [{ segment: { startIndex: 0, endIndex: text.length }, groundingChunkIndices: [0] }],
              },
            },
          ],
        });
      }),
    });
    assert.equal(res.ok, true);
    assert.match(seenUser, /Explicitly rejected by requester.*BadConverter \(No nested chapters\)/);
    assert.match(seenSystem, /exactly ONE 'Plan & Price:' line/i);
    assert.match(seenSystem, /require official evidence before marking Unmet/i);
    assert.match(seenSystem, /brief concrete reason/i);
  });

  it("separates account sign-in from telemetry and deduplicates AI exclusions semantically after custom entry", () => {
    const answers = {
      ...createInitialInterviewAnswers(),
      idea: "Offline writing organizer without AI",
      confirmedConstraints: ["Zero generative AI features anywhere in the app"],
    };
    const synth = synthesizeInterviewSpec(answers);
    const aiPrompt = synth.conditionalPrompts.find((p) => p.id === "ai-vs-telemetry");
    assert.ok(aiPrompt);
    // Semantic dedupe omits redundant generative AI suggestion while keeping telemetry & account sign-in separate
    assert.equal(
      aiPrompt.suggestions.some((s) => /generative AI/i.test(s.label)),
      false,
    );
    assert.ok(aiPrompt.suggestions.some((s) => s.label === "No telemetry or usage tracking"));
    assert.ok(aiPrompt.suggestions.some((s) => s.label === "No mandatory account sign-in"));
  });

  it("wires plain-text copy fallback below error banner, quota reset UI, and beforeunload reload guard", () => {
    const grounded = readFileSync(new URL("../src/components/GroundedSearchResult.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(grounded, /copy the text above/i);
    assert.match(grounded, /plain-text box below/i);
    assert.match(grounded, /Plain-text view/);
    assert.match(grounded, /Select all/);

    const matrix = readFileSync(new URL("../src/components/ExistingSolutionsMatrix.tsx", import.meta.url), "utf8");
    assert.match(matrix, /discoveryQuota/);
    assert.match(matrix, /Next slot resets/);
    assert.match(matrix, /Why rejected\? \(optional\)/);

    const wb = readFileSync(new URL("../src/components/SpecBuilderWorkbench.tsx", import.meta.url), "utf8");
    assert.match(wb, /beforeunload/);
    assert.match(wb, /hasUnsavedUserWork/);
  });
});

describe("Review regressions for the comparison matrix", () => {
  const reqs = buildMatrixRequirementRefs([{ title: "Edit a path", priority: "MUST_HAVE" }]);
  const item: AlternativeCandidate = {
    id: "draw", name: "Draw", kind: "EXISTING_PRODUCT", pricing: null, summary: null, url: null,
    assessments: [{
      requirementKey: "REQ-1", status: "MET", source: "REQUESTER_CONFIRMED",
      evidence: "Moved a control point and reopened it.", uncertainty: null, sourceUrl: null,
    }],
  };
  const hard = "$30/year (hard ceiling)";
  it("keeps a confirmed workflow pending until a hard budget is resolved", () => {
    assert.equal(scoreAlternativeCandidate(item, reqs).outcome, "COMPLETE_MATCH");
    assert.equal(scoreAlternativeCandidate(item, reqs, { budgetText: hard }).outcome, "NEEDS_VERIFICATION");
    assert.equal(scoreAlternativeCandidate({ ...item, pricing: "$24/year" }, reqs, { budgetText: hard }).outcome, "COMPLETE_MATCH");
  });
  it("distinguishes license terms, trials, tiers, currencies and payment periods", () => {
    for (const text of ["Open source", "CA$24/year", "$2/month or $120/year", "Free for students", "USD 5–75/year"]) {
      assert.equal(evaluateCandidateBudgetFit(text, hard).status, "UNKNOWN", text);
    }
    for (const text of ["Open source, hosted plan $120/year", "$1,200/year", "7 days free then $12/month"]) {
      assert.equal(evaluateCandidateBudgetFit(text, hard).status, "EXCEEDS_CEILING", text);
    }
    assert.equal(evaluateCandidateBudgetFit("$55/year", "Max $30/year (target — flexible for the right fit)").status, "ADVISORY");
    assert.equal(evaluateCandidateBudgetFit("One-time $60", "One-time $30 (hard ceiling)").status, "EXCEEDS_CEILING");
  });
  it("never verifies an empty test or an unsupported optional claim", () => {
    const blank = { ...item, assessments: [{ ...item.assessments[0], evidence: "" }] };
    assert.equal(scoreAlternativeCandidate(blank, reqs).verifiedMustMet, 0);
    const optional = buildMatrixRequirementRefs([{ title: "Edit a path", priority: "NICE_TO_HAVE" }]);
    assert.equal(scoreAlternativeCandidate(blank, optional).verifiedPercent, 0);
    const claim = { ...item.assessments[0], source: "DOCUMENTED" as const, sourceUrl: "https://example.org/doc" };
    assert.equal(isCellSubstantiated({ ...claim, uncertainty: "Unverified for this edition" }), false);
    assert.equal(isCellSubstantiated({ ...claim, evidence: "Unverified" }), false);
  });
  it("retains decisive file extensions and platform even when other terms fill the query", () => {
    const requirements = Array.from({ length: 20 }, (_, i) => ({
      title: "Verify ABC" + i + " controls", priority: "MUST_HAVE" as const,
    }));
    requirements.push({ title: "Read .kicad_pcb and .ai drawings with .afdesign", priority: "MUST_HAVE" });
    const query = () => buildInternalCatalogQuery({
      title: "Editable drawings", description: "- **Platform / device & input:** iPadOS with Pencil", requirements,
    });
    const before = query();
    requirements.reverse();
    assert.equal(query(), before);
    const terms = extractDiscoveryTerms(before);
    assert.ok(terms.length <= 16 && before.length <= 400);
    for (const word of ["afdesign", "kicad_pcb", "ai", "ipados"]) assert.ok(terms.includes(word), word);
    const matches = matchInternalDiscoveryProjects([{
      slug: "legacy", title: "Specialized .afdesign importer", description: "Preserves old documents",
      status: "OPEN", tags: [], acceptedSolution: null, voteCount: 0, requirementCount: 1,
    }], before);
    assert.equal(matches[0]?.slug, "legacy");
  });
});
