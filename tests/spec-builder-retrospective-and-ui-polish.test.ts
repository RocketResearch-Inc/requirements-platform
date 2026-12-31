import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { loadAiDiscoveryConfig } from "../src/lib/ai/discovery-config.ts";
import {
  buildDiscoveryUserPrompt,
  createDiscoveryProviderAdapter,
  extractStructuredSpecContext,
  parseAdaptiveInterviewQuestions,
  type AdaptiveInterviewQuestion,
} from "../src/lib/ai/discovery-providers.ts";
import {
  buildGroundedCitationLayout,
  formatGroundedAnswerForCopy,
} from "../src/lib/ai/grounded-citations.ts";
import {
  buildInternalCatalogQuery,
  buildMatrixRequirementRefs,
  extractBudgetFromDescription,
  matchInternalDiscoveryProjects,
  rankAlternativeCandidates,
  scoreAlternativeCandidate,
  type AlternativeCandidate,
} from "../src/lib/existing-solutions.ts";
import {
  IDEA_CATEGORY_PROFILES,
  buildSuggestedRevisedTitle,
  createInitialInterviewAnswers,
  synthesizeInterviewSpec,
} from "../src/lib/guided-interview.ts";
import {
  applyAiQuestionValue,
  clearAiQuestionAnswer,
  createEmptyAiQuestionState,
  isAiChipSelected,
  toggleSkipAiQuestion,
} from "../src/lib/guided-interview-ai-answers.ts";
import {
  buildClientSpecExports,
  evaluateSpecCompleteness,
} from "../src/lib/spec-builder.ts";

describe("P0: Guided interview AI answer routing, editing, toggling, and conflict safety", () => {
  const platformQ: AdaptiveInterviewQuestion = {
    id: "ai-q-1",
    question: "Where will you use this writing organizer?",
    rationale: "Sets target OS and hardware.",
    targetField: "platform",
    selectionMode: "single",
    suggestedChips: ["macOS desktop", "iPad with external keyboard"],
  };
  const pricingQ: AdaptiveInterviewQuestion = {
    id: "ai-q-2",
    question: "What are you willing to pay?",
    rationale: "Guides plan comparisons.",
    targetField: "pricing",
    selectionMode: "single",
    suggestedChips: ["One-time under $40 (target)", "Free / open-source (hard ceiling)"],
  };
  const toolsQ: AdaptiveInterviewQuestion = {
    id: "ai-q-3",
    question: "Which existing writing apps have you tried?",
    rationale: "Avoids repeating already-evaluated apps.",
    targetField: "triedTools",
    selectionMode: "multi",
    suggestedChips: ["NotePad Studio", "DraftBinder", "OutlineBox"],
  };
  const capsQ: AdaptiveInterviewQuestion = {
    id: "ai-q-4",
    question: "Which core writing workflows are required?",
    rationale: "Defines Must-Have capabilities.",
    targetField: "capabilities",
    selectionMode: "multi",
    suggestedChips: ["Drag-and-drop chapter reordering", "Plain Markdown folder storage"],
  };

  it("normalizes explicit and legacy targetField values cleanly", () => {
    const parsed = parseAdaptiveInterviewQuestions({
      questions: [
        {
          question: "Which platform do you plan to use daily?",
          rationale: "Target OS.",
          targetField: "platform",
          suggestedChips: ["Linux desktop", "macOS desktop"],
        },
        {
          question: "What annual or one-time budget fits?",
          rationale: "Pricing fit.",
          targetField: "budget",
          suggestedChips: ["Under $25 one-time"],
        },
        {
          question: "Which tools have you already tested?",
          rationale: "Prior tools.",
          targetField: "tried_tools",
          suggestedChips: ["AppAlpha", "AppBeta"],
        },
        {
          question: "What dealbreakers would make you reject an app?",
          rationale: "Exclusions.",
          targetField: "exclusions",
          suggestedChips: ["Mandatory cloud account"],
        },
      ],
    });
    assert.deepEqual(
      parsed.map((q) => [q.targetField, q.selectionMode]),
      [
        ["platform", "single"],
        ["pricing", "single"],
        ["triedTools", "multi"],
        ["constraints", "multi"],
      ],
    );
  });

  it("retains two selected tools, leaves shortcomings intact, toggles on second tap, and exports custom text", () => {
    let answers = {
      ...createInitialInterviewAnswers(),
      idea: "Offline long-form writing organizer without AI features",
      existingShortcomings: "Previous apps froze on 100k-word manuscripts.",
    };

    // 1. Platform choice + second tap toggles off cleanly
    let platformState = createEmptyAiQuestionState();
    const p1 = applyAiQuestionValue({
      answers,
      question: platformQ,
      state: platformState,
      value: "macOS desktop",
    });
    assert.equal(p1.status, "applied");
    answers = p1.nextAnswers;
    platformState = p1.nextState;
    assert.equal(answers.platformContext, "macOS desktop");
    assert.equal(isAiChipSelected(answers, platformQ, platformState, "macOS desktop"), true);

    const pToggleOff = applyAiQuestionValue({
      answers,
      question: platformQ,
      state: platformState,
      value: "macOS desktop",
    });
    assert.equal(pToggleOff.status, "applied");
    answers = pToggleOff.nextAnswers;
    platformState = pToggleOff.nextState;
    assert.equal(answers.platformContext, "");

    // Re-apply custom write-in platform answer
    const pCustom = applyAiQuestionValue({
      answers,
      question: platformQ,
      state: platformState,
      value: "Linux laptop with mechanical keyboard",
    });
    assert.equal(pCustom.status, "applied");
    answers = pCustom.nextAnswers;
    platformState = pCustom.nextState;

    // 2. Pricing choice infers target vs hard ceiling cleanly
    let pricingState = createEmptyAiQuestionState();
    const pr1 = applyAiQuestionValue({
      answers,
      question: pricingQ,
      state: pricingState,
      value: "One-time under $40 (target)",
    });
    assert.equal(pr1.status, "applied");
    answers = pr1.nextAnswers;
    pricingState = pr1.nextState;
    assert.equal(answers.pricingPreference, "One-time under $40");
    assert.equal(answers.pricingMode, "target");

    // 3. Selecting two existing tools retains BOTH and leaves shortcomings completely untouched
    let toolsState = createEmptyAiQuestionState();
    const t1 = applyAiQuestionValue({
      answers,
      question: toolsQ,
      state: toolsState,
      value: "NotePad Studio",
    });
    assert.equal(t1.status, "applied");
    answers = t1.nextAnswers;
    toolsState = t1.nextState;

    const t2 = applyAiQuestionValue({
      answers,
      question: toolsQ,
      state: toolsState,
      value: "DraftBinder",
    });
    assert.equal(t2.status, "applied");
    answers = t2.nextAnswers;
    toolsState = t2.nextState;
    assert.equal(answers.existingToolsRaw, "NotePad Studio, DraftBinder");
    assert.equal(answers.existingShortcomings, "Previous apps froze on 100k-word manuscripts.");

    // 4. Multi-select capabilities + Skip + Clear
    let capsState = createEmptyAiQuestionState();
    const c1 = applyAiQuestionValue({
      answers,
      question: capsQ,
      state: capsState,
      value: "Drag-and-drop chapter reordering",
    });
    assert.equal(c1.status, "applied");
    answers = c1.nextAnswers;
    capsState = c1.nextState;

    const c2 = applyAiQuestionValue({
      answers,
      question: capsQ,
      state: capsState,
      value: "Custom corkboard index cards for scenes",
    });
    assert.equal(c2.status, "applied");
    answers = c2.nextAnswers;
    capsState = c2.nextState;
    assert.equal(answers.confirmedCapabilities.length, 2);

    // Export preserves custom write-in platform, custom capability, both tools, and target price once
    const synth = synthesizeInterviewSpec(answers);
    const exported = buildClientSpecExports(synth.draft, "GetReqs");
    assert.match(exported.markdown, /Linux laptop with mechanical keyboard/);
    assert.match(exported.markdown, /Custom corkboard index cards for scenes/);
    assert.match(exported.markdown, /NotePad Studio, DraftBinder/);
    assert.match(exported.markdown, /One-time under \$40 \(target — flexible for the right fit\)/);
    assert.doesNotMatch(exported.markdown, /\.\./);

    // Clear removes only this question's contributions
    const cleared = clearAiQuestionAnswer({ answers, question: toolsQ, state: toolsState });
    assert.equal(cleared.nextAnswers.existingToolsRaw, "");
    assert.equal(
      cleared.nextAnswers.existingShortcomings,
      "Previous apps froze on 100k-word manuscripts.",
    );

    // Skip clears and marks skipped
    const skipped = toggleSkipAiQuestion({ answers, question: capsQ, state: capsState });
    assert.equal(skipped.nextState.skipped, true);
    assert.deepEqual(skipped.nextAnswers.confirmedCapabilities, []);
  });

  it("asks for confirmation instead of silently overwriting conflicting single-field text", () => {
    const answers = {
      ...createInitialInterviewAnswers(),
      platformContext: "macOS desktop (Apple Silicon)",
    };
    const conflict = applyAiQuestionValue({
      answers,
      question: platformQ,
      state: createEmptyAiQuestionState(),
      value: "iPad with external keyboard",
    });
    assert.equal(conflict.status, "conflict");
    assert.equal(conflict.existingValue, "macOS desktop (Apple Silicon)");

    const appended = applyAiQuestionValue({
      answers,
      question: platformQ,
      state: createEmptyAiQuestionState(),
      value: "iPad with external keyboard",
      conflictResolution: "append",
    });
    assert.equal(appended.status, "applied");
    assert.equal(
      appended.nextAnswers.platformContext,
      "macOS desktop (Apple Silicon); iPad with external keyboard",
    );
  });
});

describe("P1: Unbundled chips, non-technical Form Completeness, and second-domain transfer", () => {
  it("separates bundled creative capabilities/constraints and offers revised title & reviewable tags", () => {
    const creative = IDEA_CATEGORY_PROFILES["creative-mobile"];
    assert.equal(
      creative.suggestedCapabilities.some((c) => /vector or layer/i.test(c)),
      false,
    );
    assert.equal(
      creative.suggestedCapabilities.some((c) => /SVG,\s*PNG,\s*PDF/i.test(c)),
      false,
    );
    assert.equal(
      creative.suggestedConstraints.some((c) => /generative AI.*telemetry/i.test(c)),
      false,
    );

    const answers = {
      ...createInitialInterviewAnswers(),
      idea: "Low-cost desktop manuscript organizer alternative to LegacyWriter Pro",
      platformContext: "macOS and Windows desktop",
      targetUsers: "Novelists organizing multi-chapter drafts",
      problemContext: "Need clean outline and chapter management without AI prompts or telemetry.",
      existingToolsRaw: "LegacyWriter Pro, SimpleDocs",
      existingShortcomings: "LegacyWriter Pro added generative AI popups.",
      confirmedCapabilities: [
        "Organize chapters and scenes in a drag-and-drop outline",
        "Store manuscripts in plain local Markdown files",
        "Export clean EPUB and DOCX drafts",
      ],
      confirmedConstraints: [
        "No generative AI features (not even optional)",
        "No telemetry or usage tracking",
      ],
      deliverableFormat: "Offline desktop application for macOS and Windows with local folder storage",
      pricingPreference: "One-time purchase around $35.",
      pricingMode: "target" as const,
      manualVerificationScenario:
        "Import a 20-chapter folder, reorder three chapters, save, and reopen with zero formatting loss.",
      selectedTags: ["writing", "offline-app"],
    };

    const suggestedTitle = buildSuggestedRevisedTitle(answers);
    assert.doesNotMatch(suggestedTitle, /LegacyWriter Pro/i);
    assert.match(suggestedTitle, /manuscript organizer/i);

    const synth = synthesizeInterviewSpec({ ...answers, customTitle: suggestedTitle });
    assert.equal(synth.draft.tagsText, "writing, offline-app");
    assert.ok(synth.conditionalPrompts.some((p) => p.id === "ai-vs-telemetry"));
    assert.match(synth.draft.description, /## Hands-On Verification Scenario/);
    assert.doesNotMatch(synth.draft.description, /\.\./);

    // Non-technical spec without shell commands still scores 100/100 Form Completeness
    const report = evaluateSpecCompleteness(synth.draft);
    assert.equal(report.score, 100);
    assert.equal(report.maxScore, 100);
    assert.equal(report.grade, "Ready to share");
    assert.equal(report.checks.find((c) => c.id === "verification")?.passed, true);
  });
});

describe("P1: Grounded citation mapping, single-result copy, and Unassessed matrix handling", () => {
  it("maps UTF-8 byte groundingSupports to inline citations and keeps uncited text separate", () => {
    const text = "ToolA — opens legacy files directly. ToolA has a clean UI.";
    // "ToolA — opens legacy files directly." has an em-dash (3 UTF-8 bytes), length in bytes = 38
    const byteEnd = new TextEncoder().encode("ToolA — opens legacy files directly.").length;
    const answer = {
      text,
      suggestions: '<a href="https://www.google.com/search?q=ToolA">ToolA</a>',
      sources: [
        { uri: "https://example.org/toola-formats", title: "ToolA File Formats" },
        { uri: "https://example.org/toola-pricing", title: "ToolA Pricing" },
      ],
      supports: [{ startIndex: 0, endIndex: byteEnd, sourceIndices: [0] }],
    };

    const layout = buildGroundedCitationLayout(answer);
    assert.equal(layout.groundedRunCount, 1);
    assert.equal(layout.ungroundedRunCount, 1);
    assert.equal(layout.runs[0]?.text, "ToolA — opens legacy files directly.");
    assert.deepEqual(layout.runs[0]?.sourceIndices, [0]);
    assert.equal(layout.runs[1]?.text, " ToolA has a clean UI.");
    assert.deepEqual(layout.runs[1]?.sourceIndices, []);

    const copied = formatGroundedAnswerForCopy(answer);
    assert.match(copied, /ToolA — opens legacy files directly\. \[1\]/);
    assert.match(copied, /\[1\] ToolA File Formats — https:\/\/example\.org\/toola-formats/);
    assert.match(copied, /Uncited text has no direct source link/);
  });

  it("extracts groundingSupports in Gemini Grounding and separates prior tools from new leads", async () => {
    let sentSystem = "";
    let sentUser = "";
    const adapter = createDiscoveryProviderAdapter(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        systemInstruction?: { parts?: Array<{ text?: string }> };
        contents?: Array<{ parts?: Array<{ text?: string }> }>;
      };
      sentSystem = body.systemInstruction?.parts?.[0]?.text ?? "";
      sentUser = body.contents?.[0]?.parts?.[0]?.text ?? "";
      const text = "NovelPad supports Markdown folders (REQ-1: Met). UI speed is Unknown.";
      const segEnd = new TextEncoder().encode("NovelPad supports Markdown folders (REQ-1: Met).").length;
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text }] },
            groundingMetadata: {
              webSearchQueries: ["offline markdown manuscript organizer"],
              searchEntryPoint: {
                renderedContent: '<a href="https://www.google.com/search?q=NovelPad">NovelPad</a>',
              },
              groundingChunks: [{ web: { uri: "https://example.org/novelpad", title: "NovelPad Docs" } }],
              groundingSupports: [
                {
                  segment: { startIndex: 0, endIndex: segEnd, text: "NovelPad supports Markdown folders (REQ-1: Met)." },
                  groundingChunkIndices: [0],
                },
              ],
            },
          },
        ],
      });
    });

    const aiCfg = loadAiAssistConfig({ AI_SPEC_PROVIDER: "gemini", GEMINI_API_KEY: "fixture" });
    const discCfg = loadAiDiscoveryConfig(
      { AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "gemini-grounding", GEMINI_API_KEY: "fixture" },
      { aiConfig: aiCfg },
    );

    const res = await adapter.discoverExternalSolutions(
      {
        title: "Offline manuscript organizer",
        description: "Quiet writing workspace without AI.",
        deliverable: "Desktop app",
        tags: ["writing"],
        requirements: [{ key: "REQ-1", title: "Local Markdown folders", priority: "MUST_HAVE" }],
        existingCandidateNames: ["PriorToolA", "PriorToolB"],
      },
      discCfg,
      aiCfg,
    );

    assert.match(sentSystem, /genuinely NEW existing software products/i);
    assert.match(sentSystem, /assign exactly ONE status/i);
    assert.match(sentUser, /reference context only/i);
    assert.equal(res.groundedAnswer?.supports?.length, 1);
    assert.deepEqual(res.groundedAnswer?.supports?.[0]?.sourceIndices, [0]);
  });

  it("marks all-UNKNOWN candidates as Unassessed rather than failing them", () => {
    const reqs = buildMatrixRequirementRefs([
      { title: "Local Markdown folder storage", priority: "MUST_HAVE" },
      { title: "No generative AI features", priority: "MUST_HAVE" },
    ]);
    const unassessedCandidate: AlternativeCandidate = {
      id: "cand-1",
      name: "QuietDraft",
      kind: "EXISTING_PRODUCT",
      url: "https://example.org/quietdraft",
      summary: "Synthetic writing tool",
      pricing: "One-time $25",
      assessments: [],
    };
    const score = scoreAlternativeCandidate(unassessedCandidate, reqs);
    assert.equal(score.isUnassessed, true);
    assert.equal(score.outcome, "NEEDS_VERIFICATION");
    assert.equal(score.mustUnmet, 0);
  });
});

describe("Visual & CSS polish regressions in townsquare.css", () => {
  const css = readFileSync(new URL("../src/app/townsquare.css", import.meta.url), "utf8");

  it("scopes navbar header selectors strictly to body > header so page <header> blocks stay clean", () => {
    assert.match(css, /\[data-look\] body > header \{/);
    assert.match(css, /\[data-look="townsquare"\] body > header \{/);
    assert.doesNotMatch(css, /\[data-look(?:="townsquare")?(?:\[data-theme="dark"\])?(?::not\(\[data-theme="light"\]\))?\]\s+header\b/);
  });

  it("caps homepage sidebar h1, layers base h1/h2 defaults, restores monospace on code/pre, and maps light-mode tokens", () => {
    assert.match(css, /\.community-rail-card :is\(h1, h2\)/);
    assert.match(css, /@layer base \{[\s\S]*\[data-look\] h1 \{[\s\S]*\[data-look\] h2 \{/);
    assert.match(css, /:is\(code, pre, kbd, samp, pre\.font-mono, code\.font-mono, textarea\.font-mono\)/);
    assert.match(css, /--color-emerald-100: var\(--success\);/);
    assert.match(css, /--color-rose-100: var\(--error\);/);
    assert.match(css, /--color-slate-600: var\(--muted\);/);
  });

  it("wires Form Completeness, Unassessed labels, and single-result Copy beside Dismiss in UI components", () => {
    const wb = readFileSync(new URL("../src/components/SpecBuilderWorkbench.tsx", import.meta.url), "utf8");
    const matrix = readFileSync(new URL("../src/components/ExistingSolutionsMatrix.tsx", import.meta.url), "utf8");
    const grounded = readFileSync(new URL("../src/components/GroundedSearchResult.tsx", import.meta.url), "utf8");
    assert.match(wb, /Form Completeness/);
    assert.match(wb, /key=\{resetVersion\}/);
    assert.match(matrix, /Unassessed/);
    assert.match(grounded, /Copy result &amp; sources/);
    assert.match(grounded, /buildGroundedCitationLayout/);
  });

  it("matches header brand SVG icon with favicon, removes redundant Feed nav link, and uses 3-column feed grid", () => {
    const layout = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
    const iconSvg = readFileSync(new URL("../src/app/icon.svg", import.meta.url), "utf8");
    assert.match(iconSvg, /viewBox="0 0 64 64"/);
    assert.match(layout, /className="brand-mark-svg h-8 w-8 shrink-0 rounded-lg"/);
    assert.doesNotMatch(layout, /\{site\.mark\}/);
    assert.doesNotMatch(layout, /\{config\.appName\} Feed/);
    assert.match(layout, /href="\/spec-builder"/);
    assert.match(css, /\.brand-lockup > \.brand-mark-svg/);
    assert.match(css, /:is\(body > header > div, main, body > footer > div\) \{ max-width: 1340px; \}/);
    assert.match(css, /grid-template-columns: 200px minmax\(0, 1fr\) 280px;/);
  });
});

describe("Dogfood retest fixes: prompt preservation, pricing, catalog relevance, and atomic constraints", () => {
  it("preserves Budget and Hands-On Verification Scenario past offset 931 in outbound discovery prompts", () => {
    const filler = "Background workflow context explaining daily creative work. ".repeat(18);
    const description = [
      "Low-cost offline drawing app",
      "## Target Users, Platform & Problem",
      "- **Platform / device & input:** Tablet with stylus",
      "- **Primary task:** Create original work from scratch; Open and continue editing existing project files",
      filler,
      "## Budget & Pricing Preference",
      "- One-time under $30 or up to $30/year (target — flexible for the right fit)",
      "## Hands-On Verification Scenario",
      "Open a synthetic layered test file, edit one curve, hide a child layer, save, and reopen editable.",
    ].join("\n\n");
    assert.ok(description.indexOf("## Hands-On Verification Scenario") > 930);

    const ctx = extractStructuredSpecContext(description);
    assert.match(ctx.platform, /Tablet with stylus/);
    assert.match(ctx.primaryTask, /Create original work from scratch/);
    assert.match(ctx.budget, /One-time under \$30/);
    assert.match(ctx.verification, /hide a child layer, save, and reopen editable/);

    const prompt = buildDiscoveryUserPrompt({
      title: "Offline vector drawing app",
      description,
      deliverable: "Tablet app",
      tags: ["creative-tools"],
      requirements: [{ key: "REQ-1", title: "Editable native import", priority: "MUST_HAVE" }],
      existingCandidateNames: ["OldTool", "RejectedTool"],
    });
    assert.match(prompt, /Target Platform \/ Device & Input: Tablet with stylus/);
    assert.match(prompt, /Primary Task: Create original work from scratch/);
    assert.match(prompt, /Budget & Pricing Preference: One-time under \$30/);
    assert.match(prompt, /Hands-On Verification Scenario: Open a synthetic layered test file/);
  });

  it("demotes requester-rejected candidates and extracts budget for the matrix comparison row", () => {
    const reqs = buildMatrixRequirementRefs([
      { title: "Create original illustrations from scratch", priority: "MUST_HAVE" },
      { title: "Editable nested layers", priority: "MUST_HAVE" },
    ]);
    const candidates: AlternativeCandidate[] = [
      {
        id: "rejected-app",
        name: "ConverterStudio",
        kind: "EXISTING_PRODUCT",
        url: "https://example.org/converter",
        pricing: "$19.99 lifetime",
        summary: "Rejected by requester",
        rejected: true,
        assessments: [
          { requirementKey: "REQ-1", status: "MET", source: "DOCUMENTED", evidence: "Docs", sourceUrl: null, uncertainty: null },
          { requirementKey: "REQ-2", status: "MET", source: "DOCUMENTED", evidence: "Docs", sourceUrl: null, uncertainty: null },
        ],
      },
      {
        id: "active-lead",
        name: "VectorDraft",
        kind: "EXISTING_PRODUCT",
        url: "https://example.org/vectordraft",
        pricing: "$9.99 one-time",
        summary: "Active lead",
        assessments: [],
      },
    ];
    const ranked = rankAlternativeCandidates(candidates, reqs);
    assert.equal(ranked[0]?.candidate.name, "VectorDraft");
    assert.equal(ranked[1]?.candidate.name, "ConverterStudio");
    assert.equal(
      extractBudgetFromDescription("## Budget & Pricing Preference\n- Under $30/year (target)"),
      "Under $30/year (target)",
    );
  });

  it("prevents generated headings like 'Platform' from matching unrelated specs in internal catalog search", () => {
    const query = buildInternalCatalogQuery({
      title: "Low-cost vector drawing app for tablet",
      description:
        "## Target Users, Platform & Problem\n- **Platform / device & input:** Tablet with stylus\nNeed clean drawing without subscriptions.",
      requirements: [
        { title: "Open layered vector files directly", priority: "MUST_HAVE" },
        { title: "Pressure-sensitive stylus strokes", priority: "MUST_HAVE" },
      ],
    });
    assert.doesNotMatch(query, /## Target Users/);
    assert.doesNotMatch(query, /\*\*Platform/);

    const catalog = [
      {
        slug: "requirements-board",
        title: "Public software requirements board platform",
        description: "A platform for posting software specs and comparing solutions.",
        status: "ACCEPTED",
        tags: ["web-app", "community"],
        voteCount: 40,
        requirementCount: 8,
        acceptedSolution: {
          summary: "Hosted requirements platform.",
          deliverableUrl: "https://example.org",
          repositoryUrl: null,
          authorLabel: "@builder",
        },
      },
      {
        slug: "tablet-vector-editor",
        title: "Offline tablet vector drawing app with stylus support",
        description: "Layered vector editor with pressure-sensitive pen tools.",
        status: "OPEN",
        tags: ["creative-tools", "tablet"],
        voteCount: 4,
        requirementCount: 5,
        acceptedSolution: null,
      },
    ];

    const matches = matchInternalDiscoveryProjects(catalog, query, ["creative-tools"]);
    assert.deepEqual(matches.map((m) => m.slug), ["tablet-vector-editor"]);
  });

  it("offers four atomic file-compat choices, omits unconfirmed default tags like local-first, and deduplicates suggestions", () => {
    const answers = {
      ...createInitialInterviewAnswers(),
      idea: "Vector illustration app to edit legacy layered files",
      primaryTasks: ["Create original work from scratch", "Open and continue editing existing project files"],
      confirmedCapabilities: ["Non-destructive layer management with reliable undo/redo"],
    };
    const synth = synthesizeInterviewSpec(answers);
    // "local-first" is not confirmed in the idea/constraints, so it should stay opt-in rather than pre-selected
    assert.doesNotMatch(synth.draft.tagsText, /local-first/);
    assert.ok(synth.suggestedTags.includes("local-first"));
    assert.match(synth.draft.description, /\*\*Primary task:\*\* Create original work from scratch/);

    const filePrompt = synth.conditionalPrompts.find((p) => p.id === "file-compat");
    assert.ok(filePrompt);
    assert.ok(filePrompt.suggestions.some((s) => /Convert existing files/i.test(s.label)));
    assert.ok(filePrompt.suggestions.some((s) => /app's own editable format/i.test(s.label)));
    assert.ok(filePrompt.suggestions.some((s) => /Export or save back/i.test(s.label)));

    const hierarchyPrompt = synth.conditionalPrompts.find((p) => p.id === "hierarchy-detail");
    assert.ok(hierarchyPrompt);
    assert.ok(hierarchyPrompt.suggestions.some((s) => /nested child layers/i.test(s.label)));
  });
});

describe("Dogfood review regressions", () => {
  it("finds branded products by distinct words in the description or solution, excluding accidental substrings", () => {
    const project = {
      slug: "ink", title: "Inkpad", description: "Tablet vector drawing", status: "OPEN",
      tags: [], voteCount: 0, requirementCount: 3, acceptedSolution: null,
    };
    const accepted = {
      ...project, slug: "stylus", status: "ACCEPTED", description: "",
      acceptedSolution: { summary: "Stylus drawing", deliverableUrl: "https://example.org", repositoryUrl: null, authorLabel: "@art" },
    };
    const matches = matchInternalDiscoveryProjects([
      project, accepted, { ...project, slug: "wrong", description: "Drawing straws from a vectorization database" },
      { ...project, slug: "weak", description: "drawing drawing" },
    ], "tablet vector drawing stylus");
    assert.deepEqual(matches.map(m => m.slug), ["stylus", "ink"]);
  });

  it("asks about nested editing for plural layers, sublayers and chapters", () => {
    for (const noun of ["layers", "sublayers", "chapters"]) {
      const result = synthesizeInterviewSpec({ ...createInitialInterviewAnswers(), idea: "I need to edit " + noun });
      assert.ok(result.conditionalPrompts.some(p => p.id === "hierarchy-detail"), noun);
    }
  });
});
