import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import {
  discoveryProcessorName,
  loadAiDiscoveryConfig,
} from "../src/lib/ai/discovery-config.ts";
import {
  buildDecomposerUserPrompt,
  buildEntailmentJudgeUserPrompt,
  buildExaCandidateFollowUpQuery,
  buildExaQueriesFromSpec,
  CANDIDATE_EXTRACTION_RESPONSE_SCHEMA,
  createDiscoveryProviderAdapter,
  DECOMPOSER_RESPONSE_SCHEMA,
  enforceRetrievedSourceUrls,
  ENTAILMENT_JUDGE_RESPONSE_SCHEMA,
  ENTAILMENT_JUDGE_SYSTEM_PROMPT,
  extractNumericBoundsFromRequirement,
  inferPhysicalUnitFamily,
  isNumericBoundWeakened,
  isTrustedCandidateSourceUrl,
  normalizeExcludedSubject,
  parseEntailmentJudgments,
  parseRequirementDecomposition,
  quoteAppearsInPassage,
  quoteExcludesSubject,
  quoteExpressesExclusion,
  quoteMatchesNumericBound,
  resolveGeminiThinkingBudget,
  resolveGeminiThinkingConfig,
  validateAudit,
  VERIFIER_RESPONSE_SCHEMA,
  type PendingEntailmentClaim,
} from "../src/lib/ai/discovery-providers.ts";
import {
  ALTERNATIVES_SCHEMA_VERSION,
  buildMatrixExportJson,
  buildMatrixRequirementRefs,
  evaluateCandidateBudgetFit,
  formatMatrixExportCsv,
  formatMatrixPassagesCsv,
  formatMatrixSummaryText,
  formatStructuredPlan,
  parseAlternativesImportJson,
  parseStructuredCandidatePlan,
  rankAlternativeCandidates,
} from "../src/lib/existing-solutions.ts";

test("Exa discovery config defaults to 2-pass verified non-transient mode and supports opt-in verifyClaims on Tavily", () => {
  const exa = loadAiDiscoveryConfig({
    NODE_ENV: "production",
    AI_SPEC_PROVIDER: "gemini",
    GEMINI_API_KEY: "gem-key",
    AI_DISCOVERY_ENABLED: "true",
    AI_DISCOVERY_PROVIDER: "exa",
    EXA_API_KEY: "exa-key",
  });
  assert.equal(exa.enabled, true);
  assert.equal(exa.provider, "exa");
  assert.equal(exa.transientOnly, false);
  assert.equal(exa.verifyClaims, true);
  // Defaults to aiConfig.specModel (gemini-3.5-flash-lite) unless AI_DISCOVERY_VERIFIER_MODEL is set
  assert.equal(exa.verifierModel, null);
  assert.match(discoveryProcessorName("exa", { specProvider: "gemini" }), /Exa Search.*Gemini/);

  const tavilyVerified = loadAiDiscoveryConfig({
    NODE_ENV: "production",
    AI_SPEC_PROVIDER: "openai",
    OPENAI_API_KEY: "oa-key",
    AI_DISCOVERY_ENABLED: "true",
    AI_DISCOVERY_PROVIDER: "tavily",
    TAVILY_API_KEY: "tv-key",
    AI_DISCOVERY_VERIFY_CLAIMS: "true",
  });
  assert.equal(tavilyVerified.enabled, true);
  assert.equal(tavilyVerified.verifyClaims, true);
});

test("StructuredCandidatePlan evaluates hard ceilings purely numerically without prose regexes", () => {
  const hardCeiling = "$30/year (hard ceiling)";

  // Complete total within ceiling ($2.50/mo = $30/yr)
  const monthlyOk = parseStructuredCandidatePlan({
    amount: 2.5,
    currency: "USD",
    cadence: "month",
    tierName: "Standard",
    isCompleteTotal: true,
  });
  assert.ok(monthlyOk);
  assert.equal(formatStructuredPlan(monthlyOk), "Standard: $2.50/month");
  assert.equal(
    evaluateCandidateBudgetFit("Opaque vendor text", hardCeiling, { plan: monthlyOk }).status,
    "WITHIN_CEILING",
  );

  // Incomplete / starting total ALWAYS stays UNKNOWN regardless of low base amount
  const startingTier = parseStructuredCandidatePlan({
    amount: 9.99,
    currency: "USD",
    cadence: "year",
    tierName: "Starter",
    isCompleteTotal: false,
  });
  assert.ok(startingTier);
  assert.equal(
    evaluateCandidateBudgetFit("$9.99/year", hardCeiling, { plan: startingTier }).status,
    "UNKNOWN",
  );

  // Complete total exceeding ceiling fails cleanly
  const expensive = parseStructuredCandidatePlan({
    amount: 59.99,
    currency: "USD",
    cadence: "year",
    tierName: "Pro",
    isCompleteTotal: true,
  });
  assert.ok(expensive);
  assert.equal(
    evaluateCandidateBudgetFit(null, hardCeiling, { plan: expensive }).status,
    "EXCEEDS_CEILING",
  );

  // Structured plan survives getreqs.alternatives.v1 JSON import and drives matrix scoring
  const reqs = buildMatrixRequirementRefs([{ title: "Export BibTeX", priority: "MUST_HAVE" }]);
  const imported = parseAlternativesImportJson(
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "BibStudio",
          url: "https://bibstudio.example",
          plan: { amount: 120, currency: "USD", cadence: "year", tierName: "Pro", isCompleteTotal: true },
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "MET",
              evidence: "Official docs confirm BibTeX export.",
              sourceUrl: "https://bibstudio.example/docs",
              uncertainty: null,
            },
          ],
        },
      ],
    }),
    reqs,
  );
  assert.equal(imported.ok, true);
  if (!imported.ok) return;
  assert.equal(imported.candidates[0].pricing, "Pro: $120/year");
  const [ranked] = rankAlternativeCandidates(imported.candidates, reqs, { budgetText: hardCeiling });
  assert.equal(ranked.budgetEvaluation.status, "EXCEEDS_CEILING");
  assert.equal(ranked.outcome, "DEALBREAKER_FAILED");
});

test("Path B Exa multi-query + 2-pass adversarial verifier audits unseen-domain claims and strips fabricated URLs", async () => {
  const unseenReqs = buildMatrixRequirementRefs([
    { title: "Read and write .bib and .ris citation libraries offline", priority: "MUST_HAVE" },
    { title: "Sub-50ms instant search across 100k references", priority: "MUST_HAVE" },
    { title: "Strictly zero telemetry and no generative AI", priority: "MUST_HAVE" },
  ]);

  const input = {
    title: "Offline Academic Citation Manager",
    description: [
      "## Target Users, Platform & Problem",
      "- **Platform / device & input:** Linux and macOS desktop",
      "- **Primary task:** Manage .bib and .ris libraries offline",
      "## Budget & Pricing Preference",
      "- $30/year (hard ceiling — do not exceed)",
    ].join("\n"),
    deliverable: "Desktop application",
    tags: ["academic", "local-first"],
    requirements: unseenReqs,
  };

  const [q1, q2] = buildExaQueriesFromSpec(input);
  assert.match(q1, /\.bib/i);
  assert.match(q2, /official features documentation pricing/i);

  const exaCalls: string[] = [];
  const llmSystemPrompts: string[] = [];
  const llmUserPrompts: string[] = [];
  let llmCallIndex = 0;

  // Pass 0 (blind): sees ONLY spec requirements, emits fixed mandatory clauseIds + numericBound
  const pass0Json = JSON.stringify({
    requirements: [
      {
        requirementKey: "REQ-1",
        clauses: [
          {
            clauseId: "REQ-1.C1",
            clause: "Read and write .bib and .ris files offline",
            kind: "capability",
            excludedSubject: null,
            numericBound: null,
          },
        ],
      },
      {
        requirementKey: "REQ-2",
        clauses: [
          {
            clauseId: "REQ-2.C1",
            clause: "Sub-50ms instant search across 100k references",
            kind: "measured_benchmark",
            excludedSubject: null,
            numericBound: { operator: "<", value: 50, unit: "ms" },
          },
        ],
      },
      {
        requirementKey: "REQ-3",
        clauses: [
          {
            clauseId: "REQ-3.C1",
            clause: "Strictly zero telemetry",
            kind: "negative_exclusion",
            excludedSubject: "telemetry",
            numericBound: null,
          },
          {
            clauseId: "REQ-3.C2",
            clause: "No generative AI",
            kind: "negative_exclusion",
            excludedSubject: "AI",
            numericBound: null,
          },
        ],
      },
    ],
  });

  // Slim Pass 1: extracts ONLY candidate identity & pricing (no assessments!)
  const pass1Json = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "CiteVault",
        url: "https://citevault.example",
        urlKind: "official_vendor",
        pricing: "Pro $59/year",
        plan: { amount: 59, currency: "USD", cadence: "year", tierName: "Pro", isCompleteTotal: true },
        summary: "Desktop citation library manager.",
      },
    ],
  });

  // Pass 2 adversarial verifier audits every mandatory Pass 0 clauseId with verbatim quotes
  const pass2Json = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "CiteVault",
        url: "https://citevault.example",
        urlKind: "official_vendor",
        pricing: "Free tier available; Pro $59/year (tier required unverified)",
        plan: { amount: 59, currency: "USD", cadence: "year", tierName: "Pro", isCompleteTotal: false },
        summary: "Desktop citation library manager.",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Docs explicitly confirm offline read and write for both .bib and .ris.",
            sourceUrl: "https://citevault.example/docs/formats",
            uncertainty: null,
            clauses: [
              {
                clauseId: "REQ-1.C1",
                clause: "Read and write .bib and .ris files offline",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "CiteVault reads and writes .bib and .ris files offline",
                sourceUrl: "https://citevault.example/docs/formats",
              },
            ],
          },
          {
            requirementKey: "REQ-2",
            status: "UNKNOWN",
            evidence: "Rust indexing is mentioned, but no sub-50ms 100k benchmark is published.",
            sourceUrl: "https://citevault.example/docs/formats",
            uncertainty: "Benchmark search latency on a real 100k-entry library.",
            clauses: [
              {
                clauseId: "REQ-2.C1",
                clause: "Sub-50ms instant search across 100k references",
                kind: "measured_benchmark",
                verdict: "UNPROVEN",
                verbatimQuote: null,
                sourceUrl: null,
              },
            ],
          },
          {
            requirementKey: "REQ-3",
            status: "UNKNOWN",
            evidence: "Local offline storage is documented, but no zero-telemetry or zero-AI policy appears in retrieved passages.",
            sourceUrl: "https://hallucinated-domain.example/privacy",
            uncertainty: "Check vendor privacy policy and settings for telemetry and AI tools.",
            clauses: [
              {
                clauseId: "REQ-3.C1",
                clause: "Strictly zero telemetry",
                kind: "negative_exclusion",
                verdict: "UNPROVEN",
                verbatimQuote: null,
                excludedSubject: "telemetry",
                sourceUrl: null,
              },
              {
                clauseId: "REQ-3.C2",
                clause: "No generative AI",
                kind: "negative_exclusion",
                verdict: "UNPROVEN",
                verbatimQuote: null,
                excludedSubject: "AI",
                sourceUrl: null,
              },
            ],
          },
        ],
      },
    ],
  });

  const adapter = createDiscoveryProviderAdapter(async (url, init) => {
    const u = String(url);
    if (u.includes("api.exa.ai/search")) {
      exaCalls.push(String(init?.body));
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "CiteVault Formats & Pricing",
              url: "https://citevault.example/docs/formats",
              highlights: [
                "CiteVault reads and writes .bib and .ris files offline using a Rust index.",
                "Free desktop edition covers local libraries; Pro cloud sync is $59/year.",
              ],
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    const body = JSON.parse(String(init?.body)) as {
      messages?: Array<{ role: string; content: string }>;
    };
    llmSystemPrompts.push(body.messages?.[0]?.content ?? "");
    llmUserPrompts.push(body.messages?.[1]?.content ?? "");
    llmCallIndex += 1;
    const payload =
      llmCallIndex === 1
        ? pass0Json
        : llmCallIndex === 2
          ? pass1Json
          : llmCallIndex === 3
            ? pass2Json
            : JSON.stringify({
                decisions: [
                  { claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "Quote confirms offline .bib and .ris read/write." },
                ],
              });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: payload } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  });

  const aiConfig = loadAiAssistConfig({
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_SPEC_PROVIDER: "openai",
    OPENAI_API_KEY: "oa-test",
  });
  const discoveryConfig = loadAiDiscoveryConfig(
    {
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "exa",
      EXA_API_KEY: "exa-test",
    },
    { aiConfig },
  );

  const result = await adapter.discoverExternalSolutions(input, discoveryConfig, aiConfig);
  // 2 initial spec queries + 1 targeted per-candidate follow-up for CiteVault
  assert.equal(exaCalls.length, 3);
  assert.match(exaCalls[2], /CiteVault/);
  // Pass 0 (decomp) + Pass 1 (extract) + Pass 2 (verify) + Pass 2b (blind entailment judge)
  assert.equal(llmCallIndex, 4);
  // Pass 0 is blind: never sees vendor snippets or URLs
  assert.match(llmSystemPrompts[0], /BEFORE seeing any vendor or product evidence/i);
  assert.doesNotMatch(llmUserPrompts[0], /citevault\.example/i);
  // Pass 1 is slim identity-only extraction
  assert.match(llmSystemPrompts[1], /Do NOT include an `assessments` array/i);
  // Pass 2 receives Pass 0's mandatory clause checklist
  assert.match(llmSystemPrompts[2], /strict adversarial auditor/i);
  assert.match(llmUserPrompts[2], /REQ-2\.C1/);
  // Pass 2b is blind to candidate URLs and only receives mechanically-valid PROVEN/DENIED claims
  assert.match(llmSystemPrompts[3], /blind natural-language entailment auditor/i);
  assert.doesNotMatch(llmUserPrompts[3], /citevault\.example/i);
  assert.match(llmUserPrompts[3], /C0:REQ-1:REQ-1\.C1/);

  assert.equal(result.candidates.length, 1);
  const cand = result.candidates[0];
  assert.equal(cand.url, "https://citevault.example/");
  assert.equal(cand.plan?.isCompleteTotal, false);
  assert.equal(cand.assessments[0].status, "MET");
  assert.equal(cand.assessments[1].status, "UNKNOWN");
  assert.equal(cand.assessments[2].status, "UNKNOWN");
  // Structural URL filter stripped the hallucinated domain that wasn't in Exa results!
  assert.equal(cand.assessments[2].sourceUrl, null);

  // Confirm pure structural enforceRetrievedSourceUrls works independently too
  const filtered = enforceRetrievedSourceUrls(
    [
      {
        ...cand,
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            source: "DOCUMENTED",
            evidence: "Claimed",
            sourceUrl: "https://not-retrieved.example/fake",
            uncertainty: null,
          },
        ],
      },
    ],
    [{ title: "Official", url: "https://citevault.example/docs", snippet: "Real passage" }],
  );
  assert.equal(filtered[0].assessments[0].sourceUrl, null);
});

test("hosted discovery isolates credentials and private content even with permissive flags", () => {
  const env = {
    NODE_ENV: "production", PLATFORM_MODE: "hosted", AI_SPEC_PROVIDER: "gemini",
    AI_SPEC_API_KEY: "model-only", AI_DISCOVERY_API_KEY: "other-vendor",
    AI_DISCOVERY_ENABLED: "true", AI_ALLOW_PRIVATE_PROJECTS: "true",
    AI_DISCOVERY_ALLOW_PRIVATE_PROJECTS: "true", AI_DISCOVERY_VERIFY_CLAIMS: "false",
  };
  for (const provider of ["mock", "invalid", "exa", "tavily", "brave", "serper"]) {
    const c = loadAiDiscoveryConfig({ ...env, AI_DISCOVERY_PROVIDER: provider });
    assert.equal(c.enabled, false);
    assert.equal(c.apiKey, null);
    assert.equal(c.allowPrivateProjects, false);
  }
  const exa = loadAiDiscoveryConfig({ ...env, AI_DISCOVERY_PROVIDER: "exa", EXA_API_KEY: "only-exa" });
  assert.equal(exa.apiKey, "only-exa");
  assert.equal(exa.enabled && exa.requirePro && exa.verifyClaims, true);
  assert.equal(loadAiDiscoveryConfig(env).apiKey, "model-only");
});

test("Exa reserves once, refunds failures, and rejects partial, substituted or malformed audits", async () => {
  const { discoverExternalAlternativeSolutions } = await import("../src/lib/ai/discovery-service.ts");
  const { loadConfig } = await import("../src/lib/config.ts");
  const env = { PLATFORM_MODE: "hosted", APP_URL: "https://getreqs.io", AI_SPEC_PROVIDER: "openai",
    OPENAI_API_KEY: "model", AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "exa", EXA_API_KEY: "search" };
  const url = "https://docs.example/App?edition=Pro";
  const plan = { amount: 15, currency: "USD", cadence: "year", isCompleteTotal: true };
  const candidate = { name: "Library", url, urlKind: "official_vendor", plan, planSourceUrl: url, assessments: [
    {
      requirementKey: "REQ-1",
      status: "MET",
      sourceUrl: url,
      evidence: "Offline read and write",
      clauses: [
        {
          clauseId: "REQ-1.C1",
          clause: "Offline read and write",
          kind: "capability",
          verdict: "PROVEN",
          verbatimQuote: "Offline read and write, $15/year",
          sourceUrl: url,
        },
      ],
    },
  ] };
  const pass0 = JSON.stringify({
    requirements: [
      {
        requirementKey: "REQ-1",
        clauses: [
          {
            clauseId: "REQ-1.C1",
            clause: "Offline read and write",
            kind: "capability",
            excludedSubject: null,
            numericBound: null,
          },
        ],
      },
    ],
  });
  const slimPass1 = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [{ name: "Library", url, urlKind: "official_vendor", plan, planSourceUrl: url, summary: "Local library" }],
  });
  const draft = JSON.stringify({ schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [candidate] });
  for (const mode of ["success", "no-pages", "bad-decomp", "bad-json", "timeout", "missing", "renamed", "invented"]) {
    let searches = 0, calls = 0, reserved = 0, released = 0;
    const adapter = createDiscoveryProviderAdapter(async (endpoint, init) => {
      if (String(endpoint).includes("api.exa.ai")) {
        searches++;
        assert.equal(new Headers(init?.headers).get("x-api-key"), "search");
        return Response.json({ results: mode === "no-pages" ? [] : [{ title: "Library", url, highlights: ["Offline read and write, $15/year"] }] });
      }
      calls++;
      let content =
        calls === 1
          ? pass0
          : calls === 2
            ? slimPass1
            : calls === 3
              ? draft
              : JSON.stringify({
                  decisions: [{ claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "Confirmed." }],
                });
      if (calls === 1 && mode === "bad-decomp") content = JSON.stringify({ requirements: [] });
      if (calls === 3) {
        if (mode === "timeout") throw new Error("Timeout");
        if (mode === "bad-json") content = "not JSON";
        if (mode === "missing") content = JSON.stringify({schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [{...candidate, assessments: []}]});
        if (mode === "renamed") content = draft.replace("Library", "Other");
        if (mode === "invented") content = draft.replace('"sourceUrl":"' + url, '"sourceUrl":"' + url.toLowerCase())
          .replace('"planSourceUrl":"' + url, '"planSourceUrl":"https://docs.example/price');
      }
      return Response.json({choices: [{message: {content}}]});
    });
    const result = await discoverExternalAlternativeSolutions({
      user: { id: "test", role: "USER", accountTier: "PRO", hasActiveProSubscription: true,
        hasActiveOfficialSubscription: false, email: "test@example.org", emailVerified: new Date() },
      rawBody: { title: "Citation manager", description: "Manage references offline",
        visibility: "PUBLIC", requirements: [{ title: "Offline read and write", priority: "MUST_HAVE" }] },
      config: loadConfig(env), aiConfig: loadAiAssistConfig(env), discoveryConfig: loadAiDiscoveryConfig(env),
      adapter, consumeQuota: async () => {
        reserved++;
        return { ok: true, quota: { remaining: 7, limit: 8, windowDays: 30 }, release: async () => { released++; } };
      },
    });
    const success = mode === "success" || mode === "invented";
    // Both "success" and "invented" have a mechanically-valid clause -> Pass 2b runs (4 calls).
    const expectedCalls = mode === "no-pages" || mode === "bad-decomp" ? 1 : success ? 4 : 3;
    const expectedSearches = mode === "no-pages" || mode === "bad-decomp" ? 2 : 3;
    assert.deepEqual([searches, calls, reserved, released, result.ok], [expectedSearches, expectedCalls, 1, success ? 0 : 1, success], mode);
    if (result.ok) {
      assert.equal(result.candidates[0].plan?.isCompleteTotal, mode === "success");
      assert.equal(result.candidates[0].assessments[0].status, mode === "success" ? "MET" : "UNKNOWN");
    }
  }
});

test("Path B v2 clause verifier enforces verbatim quotes, numeric benchmarks, official URL upgrades, and dedicated verifier model", async () => {
  // 1. quoteAppearsInPassage normalizes whitespace/smart-quotes and rejects short or fabricated quotes
  assert.equal(
    quoteAppearsInPassage("supports “Apple Pencil” and Metal", "Graphic supports \"Apple Pencil\"  and Metal rendering."),
    true,
  );
  assert.equal(quoteAppearsInPassage("too short", "This passage is too short to match."), false);
  assert.equal(
    quoteAppearsInPassage("published 8ms latency benchmark", "Uses Apple Metal GPU acceleration for smooth rendering."),
    false,
  );

  // 2. Reproduce the 4 live Exa findings structurally (zero keyword lists!):
  //    - GPU acceleration passed as measured_benchmark (no digit) -> downgraded to UNKNOWN
  //    - Compound lossless SVG where only export clause is proven -> downgraded to UNKNOWN
  //    - Negative exclusion (no AI) without verbatim quote in passage -> downgraded to UNKNOWN
  //    - Third-party directory URL upgraded to retrieved official URL (or stripped if only directory)
  const reqs = buildMatrixRequirementRefs([
    { title: "Smooth low-latency stylus input", priority: "MUST_HAVE" },
    { title: "Lossless layer-preserving SVG import and export", priority: "MUST_HAVE" },
    { title: "No generative AI features", priority: "MUST_HAVE" },
  ]);
  const officialUrl = "https://vendor-app.example/features";
  const dirUrl = "https://directory-site.example/vendor-app";
  const snippets = [
    {
      title: "Vendor App Official Features",
      url: officialUrl,
      snippet: "Vendor App supports Apple Pencil with Metal GPU rendering, imports and exports SVG files, and collects no user data.",
    },
    {
      title: "Directory Listing",
      url: dirUrl,
      snippet: "Vendor App overview on a third-party directory.",
    },
  ];
  const drafts = [
    {
      id: "c1",
      name: "Vendor App",
      kind: "EXISTING_PRODUCT" as const,
      url: dirUrl,
      urlKind: "third_party_directory",
      pricing: null,
      summary: "Vector app",
      assessments: reqs.map((r) => ({
        requirementKey: r.key,
        status: "MET" as const,
        source: "DOCUMENTED" as const,
        evidence: "Claimed",
        sourceUrl: officialUrl,
        uncertainty: null,
      })),
    },
  ];

  // Pass 2 overclaims MET on all 3 AND upgrades dirUrl -> officialUrl
  const auditPayload = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "Vendor App",
        url: officialUrl,
        urlKind: "official_vendor",
        summary: "Vector app",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Uses Metal GPU rendering.",
            sourceUrl: officialUrl,
            uncertainty: null,
            clauses: [
              {
                clause: "Apple Pencil support",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "supports Apple Pencil with Metal GPU",
                sourceUrl: officialUrl,
              },
              {
                clause: "Measured low latency",
                kind: "measured_benchmark",
                verdict: "PROVEN",
                // Exact quote exists, but has NO numeric measurement -> code downgrades to UNPROVEN!
                verbatimQuote: "with Metal GPU rendering",
                sourceUrl: officialUrl,
              },
            ],
          },
          {
            requirementKey: "REQ-2",
            status: "MET",
            evidence: "Imports and exports SVG.",
            sourceUrl: officialUrl,
            uncertainty: null,
            clauses: [
              {
                clause: "SVG import and export",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "imports and exports SVG files",
                sourceUrl: officialUrl,
              },
              {
                clause: "Lossless layer-preserving round-trip fidelity",
                kind: "capability",
                verdict: "PROVEN",
                // Hallucinated quote not in snippet -> code downgrades to UNPROVEN!
                verbatimQuote: "guarantees lossless layer-preserving SVG round-trip",
                sourceUrl: officialUrl,
              },
            ],
          },
          {
            requirementKey: "REQ-3",
            status: "MET",
            evidence: "Collects no user data.",
            sourceUrl: officialUrl,
            uncertainty: null,
            // Omitting clauses entirely cannot bypass audit -> code downgrades to UNKNOWN!
            clauses: [],
          },
        ],
      },
    ],
  });

  const audited = validateAudit(auditPayload, drafts, reqs, snippets);
  assert.equal(audited[0].url, officialUrl);
  assert.equal(audited[0].assessments[0].status, "UNKNOWN");
  assert.match(audited[0].assessments[0].uncertainty ?? "", /Measured low latency/);
  assert.equal(audited[0].assessments[1].status, "UNKNOWN");
  assert.match(audited[0].assessments[1].uncertainty ?? "", /Lossless layer-preserving/);
  assert.equal(audited[0].assessments[2].status, "UNKNOWN");

  // Third-party directory urlKind strips candidate.url to null so directory pages never become identity
  const dirOnlyPayload = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "Vendor App",
        url: dirUrl,
        urlKind: "third_party_directory",
        summary: "Vector app",
        assessments: reqs.map((r) => ({
          requirementKey: r.key,
          status: "UNKNOWN",
          evidence: null,
          sourceUrl: null,
          uncertainty: "Verify directly.",
          clauses: [],
        })),
      },
    ],
  });
  const strippedDir = validateAudit(dirOnlyPayload, drafts, reqs, snippets);
  assert.equal(strippedDir[0].url, null);

  // 3. Dedicated AI_DISCOVERY_VERIFIER_MODEL override & Exa excludeDomains
  const seenModels: string[] = [];
  const seenExaBodies: Array<{ excludeDomains?: string[] }> = [];
  const pass0ModelPayload = JSON.stringify({
    requirements: [
      {
        requirementKey: "REQ-1",
        clauses: [
          { clauseId: "REQ-1.C1", clause: "Apple Pencil support", kind: "capability", excludedSubject: null, numericBound: null },
          { clauseId: "REQ-1.C2", clause: "Measured low latency", kind: "measured_benchmark", excludedSubject: null, numericBound: null },
        ],
      },
      {
        requirementKey: "REQ-2",
        clauses: [
          { clauseId: "REQ-2.C1", clause: "SVG import and export", kind: "capability", excludedSubject: null, numericBound: null },
          { clauseId: "REQ-2.C2", clause: "Lossless layer-preserving round-trip fidelity", kind: "capability", excludedSubject: null, numericBound: null },
        ],
      },
      {
        requirementKey: "REQ-3",
        clauses: [
          { clauseId: "REQ-3.C1", clause: "No generative AI features", kind: "negative_exclusion", excludedSubject: "AI", numericBound: null },
        ],
      },
    ],
  });
  const modelAdapter = createDiscoveryProviderAdapter(async (endpoint, init) => {
    const u = String(endpoint);
    if (u.includes("api.exa.ai")) {
      seenExaBodies.push(JSON.parse(String(init?.body)) as { excludeDomains?: string[] });
      return Response.json({
        results: [{ title: "Vendor App", url: officialUrl, highlights: [snippets[0].snippet] }],
      });
    }
    const body = JSON.parse(String(init?.body)) as { model?: string };
    seenModels.push(body.model ?? "");
    const payload =
      seenModels.length === 1
        ? pass0ModelPayload
        : seenModels.length === 2
          ? JSON.stringify({
              schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
              candidates: [{ name: "Vendor App", url: officialUrl, urlKind: "official_vendor", summary: "Vector app" }],
            })
          : seenModels.length === 3
            ? auditPayload
            : JSON.stringify({ decisions: [] });
    return Response.json({ choices: [{ message: { content: payload } }] });
  });
  const aiCfg = loadAiAssistConfig({
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_SPEC_PROVIDER: "openai",
    OPENAI_API_KEY: "oa-key",
    AI_SPEC_MODEL: "gpt-4o-mini",
  });
  const discCfg = loadAiDiscoveryConfig(
    {
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "exa",
      EXA_API_KEY: "exa-key",
      AI_DISCOVERY_VERIFIER_MODEL: "gpt-5-mini",
    },
    { aiConfig: aiCfg },
  );
  assert.equal(discCfg.verifierModel, "gpt-5-mini");
  await modelAdapter.discoverExternalSolutions(
    {
      title: "Vector Editor",
      description: "Test",
      deliverable: "App",
      tags: ["vector"],
      requirements: reqs,
    },
    discCfg,
    aiCfg,
  );
  // auditPayload omits Pass-0 clauseIds so 0 claims pass mechanical checks -> Pass 2b fast-paths (0 extra calls)!
  assert.deepEqual(seenModels, ["gpt-4o-mini", "gpt-4o-mini", "gpt-5-mini"]);
  assert.ok(seenExaBodies[0]?.excludeDomains?.includes("alternativeto.net"));

  // 4. Cross-tab quota sync wiring in ExistingSolutionsMatrix
  const matrix = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrix, /BroadcastChannel\("getreqs-ai-quota"\)/);
  assert.match(matrix, /cache:\s*"no-store"/);
  assert.match(matrix, /addEventListener\("pageshow"/);
  assert.match(matrix, /postMessage\(\{ type: "discovery-quota" \}\)/);
  assert.doesNotMatch(matrix, /applyQuotaUpdate\(data\.personal/);
  assert.match(matrix, /event\.data\?\.type === "discovery-quota"\) void handleRefreshQuota\(\)/);
  const route = readFileSync(path.join(process.cwd(), "src/app/api/ai/discover-solutions/route.ts"), "utf8");
  assert.match(route, /quota: snapshot\.personal, sharedQuota: snapshot\.shared/);
});

test("an incomplete audit cannot promote missing, malformed, oversized or unrelated evidence", () => {
  const reqs = buildMatrixRequirementRefs([{ title: "Measure offline search latency", priority: "MUST_HAVE" }]);
  const url = "https://vendor.example/docs";
  const other = "https://competitor.example/product";
  const directory = "https://www.alternativeto.net/software/product";
  const snippet = "Search latency measured at 12 ms. Version 12 uses Metal acceleration. Offline search is not supported.";
  const snippets = [url, other, directory].map(url => ({ url, snippet, title: "Example" }));
  const cell = { requirementKey: "REQ-1", status: "MET" as const, source: "DOCUMENTED" as const,
    sourceUrl: url, evidence: "Example search", uncertainty: null };
  const product = { id: "1", name: "Product", kind: "EXISTING_PRODUCT" as const, url, pricing: null,
    summary: null, assessments: [cell], urlKind: "official_vendor" };
  const proven = { clause: "Search latency", kind: "measured_benchmark", verdict: "PROVEN",
    verbatimQuote: "Search latency measured at 12 ms", sourceUrl: url };
  const denied = { ...proven, clause: "Offline search", kind: "capability",
    verbatimQuote: "Offline search is not supported", verdict: "DENIED" };
  const audit = (clauses: unknown[], changes = {}, fields = {}, pages = snippets) => validateAudit(JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [{...product, ...changes, assessments: [{...cell, ...fields, clauses}]}],
  }), [product], reqs, pages)[0];
  assert.equal(audit([proven]).assessments[0].status, "MET");
  const exclusion = { ...proven, kind: "negative_exclusion", clause: "No telemetry", excludedSubject: "telemetry",
    verbatimQuote: "Offline search is not supported" };
  const exclusionAudit = (quote: string) => validateAudit(JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [{...product, assessments: [{...cell, clauses: [{...exclusion, verbatimQuote: quote}]}]}],
  }), [product], buildMatrixRequirementRefs([{title: "No telemetry", priority: "MUST_HAVE"}]),
    [{url, title: "Example", snippet: "No telemetry is collected. Offline search is not supported."}]);
  assert.equal(exclusionAudit("No telemetry is collected")[0].assessments[0].status, "MET");
  assert.equal(exclusionAudit(exclusion.verbatimQuote)[0].assessments[0].status, "UNKNOWN");
  assert.equal(audit([proven, denied]).assessments[0].status, "UNMET");
  assert.notEqual(audit([...Array(8).fill(proven), denied]).assessments[0].status, "MET");
  for (const clauses of [
    [proven, null], [proven, {}], [{ ...proven, kind: "bogus" }],
    [{ ...proven, verbatimQuote: "Version 12 uses Metal acceleration" }],
    [{ ...proven, sourceUrl: other }], [{ ...proven, sourceUrl: null }],
    [{ ...proven, kind: "negative_exclusion", clause: "No AI", excludedSubject: "AI" }],
    [{ ...proven, verbatimQuote: "Search latency measured at 12 ms" + " ".repeat(260) + "invented" }],
  ]) assert.equal(audit(clauses).assessments[0].status, "UNKNOWN", JSON.stringify(clauses));
  assert.equal(audit([proven], {}, {}, []).assessments[0].status, "UNKNOWN");
  assert.equal(audit([proven], {}, { status: "UNKNOWN" }).assessments[0].status, "UNKNOWN");
  assert.equal(audit([proven], { urlKind: "unknown" }).url, null);
  assert.throws(() => audit([proven], { url: other }), /Invalid discovery audit/);
  assert.throws(() => audit([proven], { url: directory }), /Invalid discovery audit/);
  assert.equal(quoteAppearsInPassage("Search latency measured at 12 ms", "Search latency measured at 12 ms" + "ec"), false);
});

test("Path B v3 blind Pass 0 locks mandatory clauseIds so Pass 2 cannot omit unproven clauses or weaken kinds", () => {
  // Reproduce the exact 3 live Exa v2 false-MET findings:
  // 1. Doodle SVG compatibility: export evidence accepted as proof of import + export + layer preservation
  // 2. Doodle Pencil support: pressure + tilt documented, low latency omitted
  // 3. Handlebar Pencil support: Pencil support accepted without tilt and low latency
  const reqs = buildMatrixRequirementRefs([
    { title: "Lossless layer-preserving SVG import and export", priority: "MUST_HAVE" },
    { title: "Apple Pencil support with pressure, tilt, and low latency", priority: "MUST_HAVE" },
  ]);

  const decomposed = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "Import SVG files", kind: "capability", excludedSubject: null, numericBound: null },
            { clauseId: "REQ-1.C2", clause: "Export SVG files", kind: "capability", excludedSubject: null, numericBound: null },
            { clauseId: "REQ-1.C3", clause: "Preserve layers across SVG round-trip", kind: "capability", excludedSubject: null, numericBound: null },
          ],
        },
        {
          requirementKey: "REQ-2",
          clauses: [
            { clauseId: "REQ-2.C1", clause: "Apple Pencil pressure sensitivity", kind: "capability", excludedSubject: null, numericBound: null },
            { clauseId: "REQ-2.C2", clause: "Apple Pencil tilt support", kind: "capability", excludedSubject: null, numericBound: null },
            { clauseId: "REQ-2.C3", clause: "Low-latency stylus response", kind: "measured_benchmark", excludedSubject: null, numericBound: null },
          ],
        },
      ],
    },
    reqs,
  );

  const doodleUrl = "https://doodle.example/features";
  const snippets = [
    {
      title: "Doodle Features",
      url: doodleUrl,
      snippet: "Export your artwork as SVG and PNG. Supports Apple Pencil pressure and tilt on iPad.",
    },
  ];
  const drafts = [
    {
      id: "c1",
      name: "Doodle",
      kind: "EXISTING_PRODUCT" as const,
      url: doodleUrl,
      urlKind: "official_vendor",
      pricing: null,
      summary: "Vector app",
      assessments: reqs.map((r) => ({
        requirementKey: r.key,
        status: "UNKNOWN" as const,
        source: "DOCUMENTED" as const,
        evidence: null,
        sourceUrl: null,
        uncertainty: null,
      })),
    },
  ];

  // Adversarial Pass 2 tries to:
  // - Omit REQ-1.C1 (import) and REQ-1.C3 (layer preservation) and claim MET on REQ-1
  // - Downgrade REQ-2.C3's kind from measured_benchmark -> capability to pass "pressure and tilt" as MET
  const cheatingPass2 = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "Doodle",
        url: doodleUrl,
        urlKind: "official_vendor",
        summary: "Vector app",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Supports SVG export.",
            sourceUrl: doodleUrl,
            uncertainty: null,
            clauses: [
              {
                clauseId: "REQ-1.C2",
                clause: "Export SVG files",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "Export your artwork as SVG and PNG",
                sourceUrl: doodleUrl,
              },
            ],
          },
          {
            requirementKey: "REQ-2",
            status: "MET",
            evidence: "Supports Apple Pencil pressure and tilt.",
            sourceUrl: doodleUrl,
            uncertainty: null,
            clauses: [
              {
                clauseId: "REQ-2.C1",
                clause: "Apple Pencil pressure sensitivity",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "Supports Apple Pencil pressure and tilt on iPad",
                sourceUrl: doodleUrl,
              },
              {
                clauseId: "REQ-2.C2",
                clause: "Apple Pencil tilt support",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "Supports Apple Pencil pressure and tilt on iPad",
                sourceUrl: doodleUrl,
              },
              {
                clauseId: "REQ-2.C3",
                clause: "Low-latency stylus response",
                // Attempt to weaken kind from measured_benchmark -> capability!
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "Supports Apple Pencil pressure and tilt on iPad",
                sourceUrl: doodleUrl,
              },
            ],
          },
        ],
      },
    ],
  });

  const audited = validateAudit(cheatingPass2, drafts, reqs, snippets, decomposed);
  assert.equal(audited[0].assessments[0].status, "UNKNOWN");
  assert.match(audited[0].assessments[0].uncertainty ?? "", /Import SVG files/);
  assert.match(audited[0].assessments[0].uncertainty ?? "", /Preserve layers/);
  assert.equal(audited[0].assessments[1].status, "UNKNOWN");
  assert.match(audited[0].assessments[1].uncertainty ?? "", /Low-latency stylus response/);

  // Duplicate, missing, or invented clauseIds fail closed to UNKNOWN
  for (const badClauses of [
    [
      { clauseId: "REQ-1.C2", clause: "Export SVG files", kind: "capability", verdict: "PROVEN", verbatimQuote: "Export your artwork as SVG and PNG", sourceUrl: doodleUrl },
      { clauseId: "REQ-1.C2", clause: "Export SVG files", kind: "capability", verdict: "PROVEN", verbatimQuote: "Export your artwork as SVG and PNG", sourceUrl: doodleUrl },
    ],
    [
      { clauseId: "REQ-1.C99", clause: "Export SVG files", kind: "capability", verdict: "PROVEN", verbatimQuote: "Export your artwork as SVG and PNG", sourceUrl: doodleUrl },
    ],
    [
      { clause: "Export SVG files", kind: "capability", verdict: "PROVEN", verbatimQuote: "Export your artwork as SVG and PNG", sourceUrl: doodleUrl },
    ],
  ]) {
    const tampered = JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Doodle",
          url: doodleUrl,
          urlKind: "official_vendor",
          summary: "Vector app",
          assessments: [
            { requirementKey: "REQ-1", status: "MET", evidence: "SVG", sourceUrl: doodleUrl, uncertainty: null, clauses: badClauses },
            { requirementKey: "REQ-2", status: "UNKNOWN", evidence: null, sourceUrl: null, uncertainty: null, clauses: [] },
          ],
        },
      ],
    });
    const res = validateAudit(tampered, drafts, reqs, snippets, decomposed);
    assert.equal(res[0].assessments[0].status, "UNKNOWN");
  }

  // Blind Pass 0 prompt never includes vendor snippets or candidate names
  const decomposerPrompt = buildDecomposerUserPrompt({
    title: "iPad Vector Illustration",
    description: "- **Platform / device & input:** iPad with Apple Pencil",
    deliverable: "iPadOS app",
    tags: ["vector"],
    requirements: reqs,
    existingCandidateNames: ["Doodle", "Handlebar"],
  });
  assert.doesNotMatch(decomposerPrompt, /Doodle|Handlebar/i);
  assert.match(decomposerPrompt, /REQ-1 \(MUST\)/);

  // Malformed Pass 0 numericBound throws cleanly (triggering quota refund)
  assert.throws(
    () =>
      parseRequirementDecomposition(
        {
          requirements: [
            {
              requirementKey: "REQ-1",
              clauses: [{ clauseId: "REQ-1.C1", clause: "Fast", kind: "measured_benchmark", numericBound: { operator: "under", value: 50, unit: "ms" } }],
            },
            {
              requirementKey: "REQ-2",
              clauses: [{ clauseId: "REQ-2.C1", clause: "Pencil", kind: "capability", numericBound: null }],
            },
          ],
        },
        reqs,
      ),
    /Invalid requirement decomposition/,
  );
});

test("Path B v3 enforces deterministic unit-normalized numeric bounds (blocking 120 ms against 50 ms ceiling)", () => {
  // Direct numeric bound checks across units, ranges, and directional modifiers
  assert.equal(quoteMatchesNumericBound("Search latency measured at 120 ms", { operator: "<=", value: 50, unit: "ms" }), false);
  assert.equal(quoteMatchesNumericBound("Search latency measured at 12 ms", { operator: "<=", value: 50, unit: "ms" }), true);
  assert.equal(quoteMatchesNumericBound("Search latency measured at 0.12 seconds", { operator: "<=", value: 50, unit: "ms" }), false);
  assert.equal(quoteMatchesNumericBound("Search latency measured at 0.04 seconds", { operator: "<=", value: 50, unit: "ms" }), true);
  assert.equal(quoteMatchesNumericBound("Search latency measured at 50 ms", { operator: "<", value: 50, unit: "ms" }), false);
  assert.equal(quoteMatchesNumericBound("Sub-50ms search latency across local libraries", { operator: "<", value: 50, unit: "ms" }), true);
  assert.equal(quoteMatchesNumericBound("Latency ranges from 20-120 ms", { operator: "<=", value: 50, unit: "ms" }), false);
  assert.equal(quoteMatchesNumericBound("Latency ranges from 15-45 ms", { operator: "<=", value: 50, unit: "ms" }), true);
  assert.equal(quoteMatchesNumericBound("Latency is at least 20 ms", { operator: "<=", value: 50, unit: "ms" }), false);
  assert.equal(quoteMatchesNumericBound("Supports up to 120 Hz", { operator: ">=", value: 120, unit: "hz" }), false);
  assert.equal(quoteMatchesNumericBound("Maintains 120 Hz refresh rate", { operator: ">=", value: 120, unit: "hz" }), true);
  assert.equal(quoteMatchesNumericBound("Uses 150 MiB of RAM", { operator: "<=", value: 200, unit: "mb" }), true);
  assert.equal(quoteMatchesNumericBound("Uses 200 MiB of RAM", { operator: "<=", value: 200, unit: "mb" }), false);
  assert.equal(quoteMatchesNumericBound("Uses 40 MB of RAM", { operator: "<=", value: 50, unit: "ms" }), false);
  assert.equal(quoteMatchesNumericBound("Runs at 120 ms", { operator: "<=", value: 50, unit: "furlongs" }), false);

  // Requirement fallback extractor parses comparators without being fooled by "100k references"
  const extracted = extractNumericBoundsFromRequirement("Sub-50ms instant search across 100k references");
  assert.deepEqual(extracted, [{ operator: "<", value: 50, unit: "ms" }]);

  // Full validateAudit test: even if Pass 0 forgets numericBound AND Pass 2 marks 120 ms as PROVEN/MET,
  // TypeScript deterministically extracts the bound and downgrades to UNKNOWN!
  const reqs = buildMatrixRequirementRefs([
    { title: "Sub-50ms instant search across 100k references", priority: "MUST_HAVE" },
  ]);
  const decomposedWithoutBound = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            {
              clauseId: "REQ-1.C1",
              clause: "Instant search latency",
              kind: "measured_benchmark",
              excludedSubject: null,
              numericBound: null,
            },
          ],
        },
      ],
    },
    reqs,
  );
  // Safety net attached the bound from req.title!
  assert.deepEqual(decomposedWithoutBound[0].clauses[0].numericBound, { operator: "<", value: 50, unit: "ms" });

  const url = "https://citeapp.example/benchmarks";
  const drafts = [
    {
      id: "1",
      name: "CiteApp",
      kind: "EXISTING_PRODUCT" as const,
      url,
      urlKind: "official_vendor",
      pricing: null,
      summary: "Citation manager",
      assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null }],
    },
  ];
  const runBenchmarkAudit = (snippet: string, quote: string) =>
    validateAudit(
      JSON.stringify({
        schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
        candidates: [
          {
            name: "CiteApp",
            url,
            urlKind: "official_vendor",
            summary: "Citation manager",
            assessments: [
              {
                requirementKey: "REQ-1",
                status: "MET",
                evidence: "Published search benchmark.",
                sourceUrl: url,
                uncertainty: null,
                clauses: [
                  {
                    clauseId: "REQ-1.C1",
                    clause: "Instant search latency",
                    kind: "measured_benchmark",
                    verdict: "PROVEN",
                    verbatimQuote: quote,
                    sourceUrl: url,
                  },
                ],
              },
            ],
          },
        ],
      }),
      drafts,
      reqs,
      [{ title: "CiteApp Benchmarks", url, snippet }],
      decomposedWithoutBound,
    )[0].assessments[0].status;

  assert.equal(runBenchmarkAudit("Search latency measured at 120 ms on 100k items.", "Search latency measured at 120 ms"), "UNKNOWN");
  assert.equal(runBenchmarkAudit("Search latency measured at 0.12 seconds on 100k items.", "Search latency measured at 0.12 seconds"), "UNKNOWN");
  assert.equal(runBenchmarkAudit("Search latency measured at 12 ms on 100k items.", "Search latency measured at 12 ms"), "MET");
  assert.equal(runBenchmarkAudit("Search latency measured at 0.03 seconds on 100k items.", "Search latency measured at 0.03 seconds"), "MET");
});

test("Gemini 3.5 Flash verifier uses thinkingLevel, logs modelVersion, and ignores thought parts", async () => {
  // Gemini 3.5+ uses thinkingLevel (never thinkingBudget); legacy Gemini 2.5 uses thinkingBudget only.
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-3.5-flash", null, null, true), { thinkingLevel: "low" });
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-3.5-flash", "medium", 512, true), { thinkingLevel: "medium" });
  assert.equal(resolveGeminiThinkingConfig("gemini-3.5-flash-lite", null, null, true), null);
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-3.5-flash-lite", "minimal", null, true), { thinkingLevel: "minimal" });
  assert.equal(resolveGeminiThinkingConfig("gemini-3.5-flash", "high", null, false), null);
  assert.deepEqual(resolveGeminiThinkingConfig("gemini-2.5-flash", null, null, true), { thinkingBudget: 1024 });
  assert.equal(resolveGeminiThinkingBudget("gemini-2.5-flash", null, true), 1024);
  assert.equal(resolveGeminiThinkingBudget("gemini-2.5-pro", 0, true), 128);
  assert.equal(resolveGeminiThinkingBudget("gemini-3.5-flash", 1024, true), null);
  assert.equal(resolveGeminiThinkingBudget("gemini-2.0-flash", 1024, true), null);

  const aiCfg = loadAiAssistConfig({
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_SPEC_PROVIDER: "gemini",
    GEMINI_API_KEY: "gem-test",
    AI_SPEC_MODEL: "gemini-3.5-flash-lite",
  });
  const discCfg = loadAiDiscoveryConfig(
    {
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "exa",
      EXA_API_KEY: "exa-test",
      AI_DISCOVERY_VERIFIER_MODEL: "gemini-3.8-flash",
      AI_DISCOVERY_VERIFIER_THINKING_LEVEL: "medium",
    },
    { aiConfig: aiCfg },
  );
  assert.equal(discCfg.verifierModel, "gemini-3.8-flash");
  assert.equal(discCfg.verifierThinkingLevel, "medium");

  const reqs = buildMatrixRequirementRefs([{ title: "Offline export to PDF", priority: "MUST_HAVE" }]);
  const url = "https://docapp.example/features";
  const seenGeminiCalls: Array<{ model: string; thinkingConfig?: unknown; responseSchema?: unknown }> = [];
  const loggedUsage: Array<Record<string, unknown>> = [];
  const origInfo = console.info;
  console.info = (...args: unknown[]) => {
    try {
      const parsed = JSON.parse(String(args[0])) as Record<string, unknown>;
      if (parsed.event === "ai.discovery.usage") loggedUsage.push(parsed);
    } catch {
      // ignore non-JSON logs
    }
  };

  try {
    const adapter = createDiscoveryProviderAdapter(async (endpoint, init) => {
      const u = String(endpoint);
      if (u.includes("api.exa.ai")) {
        return Response.json({
          results: [{ title: "DocApp", url, highlights: ["DocApp supports offline export to PDF files."] }],
        });
      }
      const modelMatch = u.match(/\/models\/([^:]+):generateContent/);
      const body = JSON.parse(String(init?.body)) as {
        generationConfig?: { thinkingConfig?: unknown; responseSchema?: unknown };
      };
      seenGeminiCalls.push({
        model: modelMatch?.[1] ?? "",
        thinkingConfig: body.generationConfig?.thinkingConfig,
        responseSchema: body.generationConfig?.responseSchema,
      });
      const idx = seenGeminiCalls.length;
      if (idx === 1) {
        return Response.json({
          // Deliberately omit modelVersion to confirm telemetry logs null (never impersonates requestedModel)
          usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 40 },
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  requirements: [{ requirementKey: "REQ-1", clauses: [{ clauseId: "REQ-1.C1", clause: "Offline export to PDF", kind: "capability", excludedSubject: null, numericBound: null }] }],
                }),
              }],
            },
          }],
        });
      }
      if (idx === 2) {
        return Response.json({
          modelVersion: "gemini-3.5-flash-lite-001",
          usageMetadata: { promptTokenCount: 200, candidatesTokenCount: 50 },
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                  candidates: [{ name: "DocApp", url, urlKind: "official_vendor", summary: "Offline PDF tool" }],
                }),
              }],
            },
          }],
        });
      }
      if (idx === 3) {
        // Pass 2 returns a Gemini 3.8 thinking part BEFORE the JSON answer part!
        return Response.json({
          modelVersion: "gemini-3.8-flash-001",
          usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 90, thoughtsTokenCount: 120 },
          candidates: [{
            content: {
              parts: [
                { thought: true, text: "Checking whether the verbatim quote proves offline PDF export..." },
                {
                  text: JSON.stringify({
                    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                    candidates: [{
                      name: "DocApp",
                      url,
                      urlKind: "official_vendor",
                      summary: "Offline PDF tool",
                      assessments: [{
                        requirementKey: "REQ-1",
                        status: "MET",
                        evidence: "Supports offline PDF export.",
                        sourceUrl: url,
                        uncertainty: null,
                        clauses: [{
                          clauseId: "REQ-1.C1",
                          clause: "Offline export to PDF",
                          kind: "capability",
                          verdict: "PROVEN",
                          verbatimQuote: "DocApp supports offline export to PDF files",
                          sourceUrl: url,
                        }],
                      }],
                    }],
                  }),
                },
              ],
            },
          }],
        });
      }
      // Pass 2b (entailment judge) confirms the isolated claim!
      return Response.json({
        modelVersion: "gemini-3.8-flash-001",
        usageMetadata: { promptTokenCount: 140, candidatesTokenCount: 35 },
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                decisions: [{ claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "Quote directly states offline PDF export." }],
              }),
            }],
          },
        }],
      });
    });

    const result = await adapter.discoverExternalSolutions(
      {
        title: "Offline PDF Exporter",
        description: "Desktop tool",
        deliverable: "App",
        tags: ["pdf"],
        requirements: reqs,
      },
      discCfg,
      aiCfg,
    );
    assert.deepEqual(seenGeminiCalls, [
      { model: "gemini-3.5-flash-lite", thinkingConfig: undefined, responseSchema: DECOMPOSER_RESPONSE_SCHEMA },
      { model: "gemini-3.5-flash-lite", thinkingConfig: undefined, responseSchema: CANDIDATE_EXTRACTION_RESPONSE_SCHEMA },
      { model: "gemini-3.8-flash", thinkingConfig: { thinkingLevel: "medium" }, responseSchema: VERIFIER_RESPONSE_SCHEMA },
      { model: "gemini-3.8-flash", thinkingConfig: { thinkingLevel: "medium" }, responseSchema: ENTAILMENT_JUDGE_RESPONSE_SCHEMA },
    ]);
    assert.equal(result.candidates[0].assessments[0].status, "MET");
    assert.deepEqual(
      loggedUsage.map((u) => [u.stage, u.model, u.requestedModel]),
      [
        ["decomposition", null, "gemini-3.5-flash-lite"],
        ["extraction", "gemini-3.5-flash-lite-001", "gemini-3.5-flash-lite"],
        ["verification", "gemini-3.8-flash-001", "gemini-3.8-flash"],
        ["entailment", "gemini-3.8-flash-001", "gemini-3.8-flash"],
      ],
    );
  } finally {
    console.info = origInfo;
  }
});

test("Path B v3 rejects weakened Pass-0 bounds, cross-dimension units (40 MB for latency), and positive telemetry polarity", () => {
  // 1. Authoritative original-spec numeric bounds: Pass 0 cannot weaken 50 ms -> 150 ms
  assert.equal(
    isNumericBoundWeakened({ operator: "<=", value: 150, unit: "ms" }, { operator: "<", value: 50, unit: "ms" }),
    true,
  );
  assert.equal(
    isNumericBoundWeakened({ operator: "<=", value: 40, unit: "ms" }, { operator: "<", value: 50, unit: "ms" }),
    false,
  );
  const latencyReq = buildMatrixRequirementRefs([
    { title: "Sub-50ms instant search across 100k references", priority: "MUST_HAVE" },
  ]);
  assert.throws(
    () =>
      parseRequirementDecomposition(
        {
          requirements: [
            {
              requirementKey: "REQ-1",
              clauses: [
                {
                  clauseId: "REQ-1.C1",
                  clause: "Search under 150 ms",
                  kind: "measured_benchmark",
                  numericBound: { operator: "<=", value: 150, unit: "ms" },
                },
              ],
            },
          ],
        },
        latencyReq,
      ),
    /Invalid requirement decomposition/,
  );

  // Even if validateAudit is called directly with a manually weakened Pass-0 bound (150 ms),
  // original spec "< 50 ms" overrides it and rejects "120 ms" while still passing "12 ms"!
  const url = "https://vendor.example/docs";
  const weakenedDecomp = [
    {
      requirementKey: "REQ-1",
      clauses: [
        {
          clauseId: "REQ-1.C1",
          clause: "Search latency",
          kind: "measured_benchmark" as const,
          numericBound: { operator: "<=" as const, value: 150, unit: "ms" },
        },
      ],
    },
  ];
  const makeDraft = (reqs: ReturnType<typeof buildMatrixRequirementRefs>) => [
    {
      id: "1",
      name: "VendorApp",
      kind: "EXISTING_PRODUCT" as const,
      url,
      urlKind: "official_vendor",
      pricing: null,
      summary: "Test app",
      assessments: reqs.map((r) => ({
        requirementKey: r.key,
        status: "UNKNOWN" as const,
        source: "DOCUMENTED" as const,
        evidence: null,
        sourceUrl: null,
        uncertainty: null,
      })),
    },
  ];
  const auditOne = (
    reqs: ReturnType<typeof buildMatrixRequirementRefs>,
    decomp: Parameters<typeof validateAudit>[4],
    snippet: string,
    clause: Record<string, unknown>,
    status = "MET",
  ) =>
    validateAudit(
      JSON.stringify({
        schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
        candidates: [
          {
            name: "VendorApp",
            url,
            urlKind: "official_vendor",
            summary: "Test app",
            assessments: [
              {
                requirementKey: "REQ-1",
                status,
                evidence: "Documented on vendor page.",
                sourceUrl: url,
                uncertainty: null,
                clauses: [clause],
              },
            ],
          },
        ],
      }),
      makeDraft(reqs),
      reqs,
      [{ title: "VendorApp", url, snippet }],
      decomp,
    )[0].assessments[0].status;

  assert.equal(
    auditOne(
      latencyReq,
      weakenedDecomp,
      "Search latency measured at 120 ms.",
      { clauseId: "REQ-1.C1", clause: "Search latency", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Search latency measured at 120 ms", sourceUrl: url },
    ),
    "UNKNOWN",
  );
  assert.equal(
    auditOne(
      latencyReq,
      weakenedDecomp,
      "Search latency measured at 12 ms on 100,000 references.",
      { clauseId: "REQ-1.C1", clause: "Search latency", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Search latency measured at 12 ms on 100,000 references", sourceUrl: url },
    ),
    "MET",
  );

  // Semantic workload & metric scope checks (100 vs 100k references, animation vs search latency)
  // are audited by Pass 2b's blind entailment judge rather than brittle English regexes;
  // verify that a Pass 2b REJECT decision deterministically downgrades the cell and surfaces its reason.
  const pendingScopeClaims: PendingEntailmentClaim[] = [];
  const rawSmallerCorpus = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "VendorApp",
        url,
        urlKind: "official_vendor",
        summary: "Test app",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Documented on vendor page.",
            sourceUrl: url,
            uncertainty: null,
            clauses: [
              { clauseId: "REQ-1.C1", clause: "Search latency", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Search latency measured at 12 ms on 100 references", sourceUrl: url },
            ],
          },
        ],
      },
    ],
  });
  validateAudit(
    rawSmallerCorpus,
    makeDraft(latencyReq),
    latencyReq,
    [{ title: "VendorApp", url, snippet: "Search latency measured at 12 ms on 100 references." }],
    weakenedDecomp,
    undefined,
    { collectPendingClaims: pendingScopeClaims },
  );
  assert.equal(pendingScopeClaims.length, 1);
  assert.equal(pendingScopeClaims[0].requirementTitle, "Sub-50ms instant search across 100k references");
  const rejectedCorpus = validateAudit(
    rawSmallerCorpus,
    makeDraft(latencyReq),
    latencyReq,
    [{ title: "VendorApp", url, snippet: "Search latency measured at 12 ms on 100 references." }],
    weakenedDecomp,
    undefined,
    {
      decisions: new Map([
        [pendingScopeClaims[0].claimId, { decision: "REJECT", reason: "Measured on 100 references, not the required 100k references." }],
      ]),
    },
  )[0].assessments[0];
  assert.equal(rejectedCorpus.status, "UNKNOWN");
  assert.match(rejectedCorpus.uncertainty ?? "", /100 references, not the required 100k/i);

  // 2. Cross-dimension unit check: "40 MB download size" cannot prove "Low-latency stylus response"
  assert.equal(inferPhysicalUnitFamily("Low-latency stylus response"), "time");
  assert.equal(inferPhysicalUnitFamily("Compact download size"), "bytes");
  const qualLatencyReq = buildMatrixRequirementRefs([
    { title: "Low-latency Apple Pencil response", priority: "MUST_HAVE" },
  ]);
  const qualDecomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "Low-latency stylus response", kind: "measured_benchmark", numericBound: null },
          ],
        },
      ],
    },
    qualLatencyReq,
  );
  assert.equal(qualDecomp[0].clauses[0].unitFamily, "time");
  assert.equal(
    auditOne(
      qualLatencyReq,
      qualDecomp,
      "Lightweight 40 MB download size on iPadOS.",
      { clauseId: "REQ-1.C1", clause: "Low-latency stylus response", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Lightweight 40 MB download size on iPadOS", sourceUrl: url },
    ),
    "UNKNOWN",
  );
  assert.equal(
    auditOne(
      qualLatencyReq,
      qualDecomp,
      "Measured 9 ms Apple Pencil latency on iPadOS.",
      { clauseId: "REQ-1.C1", clause: "Low-latency stylus response", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Measured 9 ms Apple Pencil latency on iPadOS", sourceUrl: url },
    ),
    "MET",
  );

  // 3. Negative exclusion polarity: "We collect usage telemetry" cannot prove "No telemetry"
  assert.equal(quoteExpressesExclusion("We collect usage telemetry to improve the app"), false);
  assert.equal(quoteExpressesExclusion("No telemetry is collected by default"), true);
  assert.equal(quoteExpressesExclusion("Zero-telemetry local desktop app"), true);
  const noTelemetryReq = buildMatrixRequirementRefs([
    { title: "Strictly no telemetry", priority: "MUST_HAVE" },
  ]);
  const noTelemetryDecomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "Strictly no telemetry", kind: "negative_exclusion", excludedSubject: "telemetry", numericBound: null },
          ],
        },
      ],
    },
    noTelemetryReq,
  );
  assert.equal(
    auditOne(
      noTelemetryReq,
      noTelemetryDecomp,
      "We collect usage telemetry to improve product reliability.",
      { clauseId: "REQ-1.C1", clause: "Strictly no telemetry", kind: "negative_exclusion", excludedSubject: "telemetry", verdict: "PROVEN", verbatimQuote: "We collect usage telemetry to improve product reliability", sourceUrl: url },
    ),
    "UNKNOWN",
  );
  // Positive control: explicit denial of telemetry passes MET
  assert.equal(
    auditOne(
      noTelemetryReq,
      noTelemetryDecomp,
      "VendorApp collects zero telemetry and never phones home.",
      { clauseId: "REQ-1.C1", clause: "Strictly no telemetry", kind: "negative_exclusion", excludedSubject: "telemetry", verdict: "PROVEN", verbatimQuote: "VendorApp collects zero telemetry and never phones home", sourceUrl: url },
    ),
    "MET",
  );
  // Affirmative telemetry collection with verdict DENIED still cleanly produces UNMET
  assert.equal(
    auditOne(
      noTelemetryReq,
      noTelemetryDecomp,
      "We collect usage telemetry to improve product reliability.",
      { clauseId: "REQ-1.C1", clause: "Strictly no telemetry", kind: "negative_exclusion", excludedSubject: "telemetry", verdict: "DENIED", verbatimQuote: "We collect usage telemetry to improve product reliability", sourceUrl: url },
      "UNMET",
    ),
    "UNMET",
  );

  // 4. Core excludedSubject normalization & subject-bound contrast polarity
  assert.equal(normalizeExcludedSubject("mandatory cloud account"), "cloud account");
  assert.equal(normalizeExcludedSubject("strictly any telemetry"), "telemetry");
  assert.equal(quoteExcludesSubject("No cloud account is required.", "cloud account"), true);
  assert.equal(quoteExcludesSubject("We show no ads but a cloud account is required.", "cloud account"), false);
  assert.equal(quoteExcludesSubject("We show no ads, a cloud account is required.", "cloud account"), false);
  assert.equal(quoteExcludesSubject("We show no ads — a cloud account is required.", "cloud account"), false);
  assert.equal(quoteExcludesSubject("No telemetry, cloud account, or ads.", "cloud account"), true);

  // Single-clause exclusion: "No cloud account is required." satisfies "No mandatory cloud account"
  const singleCloudReq = buildMatrixRequirementRefs([
    { title: "No mandatory cloud account", priority: "MUST_HAVE" },
  ]);
  const singleCloudDecomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "No mandatory cloud account", kind: "negative_exclusion", excludedSubject: "mandatory cloud account", numericBound: null },
          ],
        },
      ],
    },
    singleCloudReq,
  );
  assert.equal(singleCloudDecomp[0].clauses[0].excludedSubject, "cloud account");
  assert.equal(
    auditOne(
      singleCloudReq,
      singleCloudDecomp,
      "Aster Cite runs locally offline. No cloud account is required.",
      { clauseId: "REQ-1.C1", clause: "No mandatory cloud account", kind: "negative_exclusion", excludedSubject: "mandatory cloud account", verdict: "PROVEN", verbatimQuote: "No cloud account is required", sourceUrl: url },
    ),
    "MET",
  );
  // Contrast traps fail closed even though "no" appears earlier in the sentence!
  assert.equal(
    auditOne(
      singleCloudReq,
      singleCloudDecomp,
      "We show no ads but a cloud account is required.",
      { clauseId: "REQ-1.C1", clause: "No mandatory cloud account", kind: "negative_exclusion", excludedSubject: "mandatory cloud account", verdict: "PROVEN", verbatimQuote: "We show no ads but a cloud account is required", sourceUrl: url },
    ),
    "UNKNOWN",
  );
  assert.equal(
    auditOne(
      singleCloudReq,
      singleCloudDecomp,
      "We show no ads, a cloud account is required.",
      { clauseId: "REQ-1.C1", clause: "No mandatory cloud account", kind: "negative_exclusion", excludedSubject: "mandatory cloud account", verdict: "PROVEN", verbatimQuote: "We show no ads, a cloud account is required", sourceUrl: url },
    ),
    "UNKNOWN",
  );

  // Compound exclusion: BOTH telemetry AND cloud account clauses must be proven for MET
  const compoundExclReq = buildMatrixRequirementRefs([
    { title: "No telemetry or mandatory cloud account", priority: "MUST_HAVE" },
  ]);
  const compoundExclDecomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "No telemetry", kind: "negative_exclusion", excludedSubject: "telemetry", numericBound: null },
            { clauseId: "REQ-1.C2", clause: "No mandatory cloud account", kind: "negative_exclusion", excludedSubject: "mandatory cloud account", numericBound: null },
          ],
        },
      ],
    },
    compoundExclReq,
  );
  const auditCompound = (snippet: string, clauses: Array<Record<string, unknown>>) =>
    validateAudit(
      JSON.stringify({
        schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
        candidates: [
          {
            name: "VendorApp",
            url,
            urlKind: "official_vendor",
            summary: "Test app",
            assessments: [
              { requirementKey: "REQ-1", status: "MET", evidence: "Documented.", sourceUrl: url, uncertainty: null, clauses },
            ],
          },
        ],
      }),
      makeDraft(compoundExclReq),
      compoundExclReq,
      [{ title: "VendorApp", url, snippet }],
      compoundExclDecomp,
    )[0].assessments[0].status;

  const exclSnippet = "Aster Cite collects zero telemetry. No cloud account is required.";
  const telemetryClause = { clauseId: "REQ-1.C1", clause: "No telemetry", kind: "negative_exclusion", excludedSubject: "telemetry", verdict: "PROVEN", verbatimQuote: "Aster Cite collects zero telemetry", sourceUrl: url };
  const cloudClause = { clauseId: "REQ-1.C2", clause: "No mandatory cloud account", kind: "negative_exclusion", excludedSubject: "mandatory cloud account", verdict: "PROVEN", verbatimQuote: "No cloud account is required", sourceUrl: url };
  assert.equal(auditCompound(exclSnippet, [telemetryClause, cloudClause]), "MET");
  // Omitting either mandatory clause prevents MET!
  assert.equal(auditCompound(exclSnippet, [cloudClause]), "UNKNOWN");
  assert.equal(auditCompound(exclSnippet, [telemetryClause]), "UNKNOWN");

  // 5. Two independent valid time bounds in the same requirement (startup < 2s AND search < 50ms) pass MET!
  const dualTimeReq = buildMatrixRequirementRefs([
    { title: "Startup under 2 seconds and search under 50 ms", priority: "MUST_HAVE" },
  ]);
  const dualTimeDecomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "Startup under 2 seconds", kind: "measured_benchmark", numericBound: { operator: "<", value: 2, unit: "s" } },
            { clauseId: "REQ-1.C2", clause: "Search under 50 ms", kind: "measured_benchmark", numericBound: { operator: "<", value: 50, unit: "ms" } },
          ],
        },
      ],
    },
    dualTimeReq,
  );
  const dualRes = validateAudit(
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "VendorApp",
          url,
          urlKind: "official_vendor",
          summary: "Test app",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "MET",
              evidence: "Measured startup and search times.",
              sourceUrl: url,
              uncertainty: null,
              clauses: [
                { clauseId: "REQ-1.C1", clause: "Startup under 2 seconds", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Cold startup takes 1.2 seconds on Linux", sourceUrl: url },
                { clauseId: "REQ-1.C2", clause: "Search under 50 ms", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Full-text search completes in 12 ms", sourceUrl: url },
              ],
            },
          ],
        },
      ],
    }),
    makeDraft(dualTimeReq),
    dualTimeReq,
    [{ title: "VendorApp", url, snippet: "Cold startup takes 1.2 seconds on Linux. Full-text search completes in 12 ms." }],
    dualTimeDecomp,
  )[0].assessments[0].status;
  assert.equal(dualRes, "MET");

  // 6. Clipped lower limit: quoting "12 ms on 100k references" from "Search latency is at least 12 ms on 100k references" fails closed!
  assert.equal(
    auditOne(
      latencyReq,
      weakenedDecomp,
      "Search latency is at least 12 ms on 100k references.",
      { clauseId: "REQ-1.C1", clause: "Search latency", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "12 ms on 100k references", sourceUrl: url },
    ),
    "UNKNOWN",
  );
});

test("Round 6 & 7 architecture: 5 mechanical invariants + Pass 2b blind entailment judge (zero hardcoded IDs, zero semantic regex tables)", async () => {
  // 0. Static architecture invariant: zero hardcoded App Store IDs and zero semantic regex piles in discovery-providers.ts!
  const providersSource = readFileSync(
    path.join(process.cwd(), "src/lib/ai/discovery-providers.ts"),
    "utf8",
  );
  assert.doesNotMatch(providersSource, /1219074514/);
  assert.doesNotMatch(providersSource, /reviewedListings/);
  assert.doesNotMatch(providersSource, /function hasRequiredEvidence/);
  assert.doesNotMatch(providersSource, /LOSSY_CONVERSION_CONTRADICTION_RE/);
  assert.doesNotMatch(providersSource, /quoteSupportsCapabilityClause/);
  assert.doesNotMatch(providersSource, /quoteContradictsClause/);
  assert.match(ENTAILMENT_JUDGE_SYSTEM_PROMPT, /blind natural-language entailment auditor/i);

  // 1. Mechanical Gate 1 (Attribution & Store <-> Vendor linking without hardcoded IDs)
  const afReq = buildMatrixRequirementRefs([
    { title: "Import Affinity Designer (.afdesign) files preserving editable layers", priority: "MUST_HAVE" },
  ]);
  const afDecomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", numericBound: null },
            { clauseId: "REQ-1.C2", clause: "Preserve editable vector layers", kind: "capability", numericBound: null },
          ],
        },
      ],
    },
    afReq,
  );
  const graphicUrl = "https://www.graphic.com/ipad/";
  const linearityStoreUrl = "https://apps.apple.com/us/app/linearity-curve/id1219074514";
  const linearityCompUrl = "https://www.linearity.io/comparison/affinity-designer/";
  const linearityPricingUrl = "https://www.linearity.io/pricing/";
  const amadineIpad = "https://apps.apple.com/us/app/amadine-vector-design-and-art/id1339199390";
  const amadineMac = "https://apps.apple.com/us/app/amadine-vector-design-art/id1339198386";
  const competitorUrl = "https://competitor.example/affinity-review";
  const dirUrl = "https://www.alternativeto.net/software/linearity-curve/";

  const linearityStorePassage =
    "Linearity Curve on the App Store. Vector design on iPad with Apple Pencil. Developer Website: https://www.linearity.io";
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityStoreUrl,
      linearityCompUrl,
      "Linearity Curve vs Affinity Designer: Linearity Curve does not support opening .afdesign files.",
      linearityStorePassage,
    ),
    true,
  );
  // Reverse direction (vendor host -> official store listing) trusted when store links back to vendor
  assert.equal(
    isTrustedCandidateSourceUrl("Linearity Curve", linearityPricingUrl, linearityStoreUrl, linearityStorePassage),
    true,
  );
  // Reciprocal immutable store-ID link on vendor page works even if Exa's store highlight omits the footer link
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityStoreUrl,
      linearityCompUrl,
      `Linearity Curve vs Affinity Designer. Download on App Store: ${linearityStoreUrl}`,
      "Linearity Curve on the App Store. Vector design on iPad.",
    ),
    true,
  );
  // Without explicit listing link OR reciprocal store-ID link, fails closed (zero hardcoded IDs!)
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityStoreUrl,
      linearityCompUrl,
      "Linearity Curve vs Affinity Designer: Linearity Curve does not support opening .afdesign files.",
      "Linearity Curve on the App Store. Vector design on iPad.",
    ),
    false,
  );
  // Competitor domain mentioned in store listing ("Import from https://figma.com"), directories, and mismatched hosts MUST fail closed
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityStoreUrl,
      "https://www.figma.com/pricing",
      "Figma pricing and Linearity Curve comparison.",
      "Linearity Curve on the App Store. Import from https://www.figma.com and switch from figma.com!",
    ),
    false,
  );
  assert.equal(
    isTrustedCandidateSourceUrl("Linearity Curve", linearityStoreUrl, competitorUrl, "Linearity Curve review", linearityStorePassage),
    false,
  );
  assert.equal(
    isTrustedCandidateSourceUrl("Linearity Curve", linearityStoreUrl, dirUrl, "Linearity Curve alternatives", linearityStorePassage),
    false,
  );
  assert.equal(
    isTrustedCandidateSourceUrl("Vendor App", "https://vendor.example/app", competitorUrl, "Vendor App"),
    false,
  );
  // Wrong store edition (Mac vs iPad) MUST fail closed
  assert.equal(
    isTrustedCandidateSourceUrl("Amadine", amadineIpad, amadineMac, "Amadine for Mac", "Amadine for iPad"),
    false,
  );

  // Wrong-product and wrong-edition URLs & evidence MUST be stripped on UNKNOWN and PARTIAL cells!
  const req = buildMatrixRequirementRefs([
    { title: "Vector path and layer editing with non-destructive undo/redo", priority: "MUST_HAVE" },
  ]);
  const undoClauses = [
    { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability" as const },
    { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability" as const },
  ];
  const attributionSnippets = [
    { title: "Linearity Curve", url: linearityStoreUrl, snippet: "Vector design on iPad with paths and layers." },
    { title: "Graphic for iPad", url: graphicUrl, snippet: "Graphic for iPad supports vector paths and layers." },
    { title: "Amadine for iPad", url: amadineIpad, snippet: "Vector drawing app for iPad." },
    { title: "Amadine for Mac", url: amadineMac, snippet: "Vector drawing app for macOS." },
  ];
  const wrongProductDraft = {
    id: "lin",
    name: "Linearity Curve",
    kind: "EXISTING_PRODUCT" as const,
    url: linearityStoreUrl,
    urlKind: "official_store",
    pricing: null,
    summary: "iPad vector app",
    assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null }],
  };
  const wrongEditionDraft = {
    id: "ama",
    name: "Amadine",
    kind: "EXISTING_PRODUCT" as const,
    url: amadineIpad,
    urlKind: "official_store",
    pricing: null,
    summary: "iPad vector app",
    assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null }],
  };
  const misattributedAudit = validateAudit(
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Linearity Curve",
          url: linearityStoreUrl,
          urlKind: "official_store",
          summary: "iPad vector app",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "PARTIAL",
              evidence: "Graphic for iPad supports vector layers.",
              sourceUrl: graphicUrl,
              uncertainty: null,
              clauses: [
                { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability", verdict: "PROVEN", verbatimQuote: "Vector design on iPad with paths and layers", sourceUrl: linearityStoreUrl },
                { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null },
              ],
            },
          ],
        },
        {
          name: "Amadine",
          url: amadineIpad,
          urlKind: "official_store",
          summary: "iPad vector app",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "UNKNOWN",
              evidence: "Mac edition description.",
              sourceUrl: amadineMac,
              uncertainty: "Needs confirmation.",
              clauses: [
                { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null },
                { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null },
              ],
            },
          ],
        },
      ],
    }),
    [wrongProductDraft, wrongEditionDraft],
    req,
    attributionSnippets,
    [{ requirementKey: "REQ-1", clauses: undoClauses }],
  );
  // PARTIAL preserves trusted clause URL and replaces untrusted Graphic evidence with verified quote
  assert.equal(misattributedAudit[0].assessments[0].status, "PARTIAL");
  assert.equal(misattributedAudit[0].assessments[0].sourceUrl, linearityStoreUrl);
  assert.doesNotMatch(misattributedAudit[0].assessments[0].evidence ?? "", /Graphic for iPad/i);
  // UNKNOWN strips wrong-edition Mac URL and Mac prose completely
  assert.equal(misattributedAudit[1].assessments[0].status, "UNKNOWN");
  assert.equal(misattributedAudit[1].assessments[0].sourceUrl, null);
  assert.equal(misattributedAudit[1].assessments[0].evidence, null);

  // enforceRetrievedSourceUrls independently strips wrong-product & wrong-edition URLs on UNKNOWN cells too
  const enforcedStripped = enforceRetrievedSourceUrls(
    [
      {
        ...wrongProductDraft,
        assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN", source: "DOCUMENTED", evidence: "Wrong product", sourceUrl: graphicUrl, uncertainty: "Check" }],
      },
      {
        ...wrongEditionDraft,
        assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN", source: "DOCUMENTED", evidence: "Mac edition", sourceUrl: amadineMac, uncertainty: "Check" }],
      },
    ],
    attributionSnippets,
  );
  assert.equal(enforcedStripped[0].assessments[0].sourceUrl, null);
  assert.equal(enforcedStripped[0].assessments[0].evidence, null);
  assert.equal(enforcedStripped[1].assessments[0].sourceUrl, null);
  assert.equal(enforcedStripped[1].assessments[0].evidence, null);

  // Companion official pricing page preserves isCompleteTotal = true in enforceRetrievedSourceUrls
  const denialQuote = "Linearity Curve does not support opening .afdesign or Affinity Designer files.";
  const linearitySnippets = [
    { title: "Linearity Curve on the App Store", url: linearityStoreUrl, snippet: linearityStorePassage },
    { title: "Linearity Curve vs Affinity Designer", url: linearityCompUrl, snippet: denialQuote },
    { title: "Linearity Curve Pricing", url: linearityPricingUrl, snippet: "Linearity Curve Starter is Free; Pro is $9.99/month." },
  ];
  const linearityDraft = [
    {
      id: "lin1",
      name: "Linearity Curve",
      kind: "EXISTING_PRODUCT" as const,
      url: linearityStoreUrl,
      urlKind: "official_store",
      pricing: null,
      plan: { amount: 9.99, currency: "USD" as const, cadence: "month" as const, tierName: "Pro", isCompleteTotal: true },
      planSourceUrl: linearityPricingUrl,
      summary: "iPad vector editor",
      assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null }],
    },
  ];
  const deniedLinearity = validateAudit(
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Linearity Curve",
          url: linearityStoreUrl,
          urlKind: "official_store",
          plan: { amount: 9.99, currency: "USD", cadence: "month", tierName: "Pro", isCompleteTotal: true },
          planSourceUrl: linearityPricingUrl,
          summary: "iPad vector editor",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "UNMET",
              evidence: "Official comparison page denies .afdesign import.",
              sourceUrl: linearityCompUrl,
              uncertainty: null,
              clauses: [
                { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", verdict: "DENIED", verbatimQuote: denialQuote, sourceUrl: linearityCompUrl },
                { clauseId: "REQ-1.C2", clause: "Preserve editable vector layers", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null },
              ],
            },
          ],
        },
      ],
    }),
    linearityDraft,
    afReq,
    linearitySnippets,
    afDecomp,
  )[0];
  const enforcedLinearity = enforceRetrievedSourceUrls([deniedLinearity], linearitySnippets);
  assert.equal(enforcedLinearity[0].plan?.isCompleteTotal, true);
  assert.equal(enforcedLinearity[0].assessments[0].status, "UNMET");

  // 2. Mechanical Gate 5 (Conservative PARTIAL + explicit conflict note)
  const graphicExact = "Open .af and .afdesign documents with editable vector paths, layers, and text.";
  const cautiousPartial = validateAudit(
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Graphic",
          url: graphicUrl,
          urlKind: "official_vendor",
          summary: "iPad vector editor",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "PARTIAL",
              evidence: "Graphic opens .afdesign files with editable paths, layers, and text.",
              sourceUrl: graphicUrl,
              uncertainty: null,
              clauses: [
                { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", verdict: "PROVEN", verbatimQuote: graphicExact, sourceUrl: graphicUrl },
                { clauseId: "REQ-1.C2", clause: "Preserve editable vector layers", kind: "capability", verdict: "PROVEN", verbatimQuote: graphicExact, sourceUrl: graphicUrl },
              ],
            },
          ],
        },
      ],
    }),
    [
      {
        id: "g1",
        name: "Graphic",
        kind: "EXISTING_PRODUCT",
        url: graphicUrl,
        urlKind: "official_vendor",
        pricing: null,
        summary: "iPad vector editor",
        assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN", source: "DOCUMENTED", evidence: null, sourceUrl: null, uncertainty: null }],
      },
    ],
    afReq,
    [{ title: "Graphic for iPad", url: graphicUrl, snippet: graphicExact }],
    afDecomp,
  )[0].assessments[0];
  assert.equal(cautiousPartial.status, "PARTIAL");
  assert.match(cautiousPartial.uncertainty ?? "", /Verifier rated Partial even though all mandatory clauses/i);

  // 3. Pass 2b Blind Entailment Judge contract:
  //    - Blind prompt excludes product name/URL
  //    - Accepts genuine synonyms ("works without internet" -> "offline operation")
  //    - Rejects semantic contradictions & unrelated quotes ("text converted to outlines", "manuscript folders", "unrelated brush") and surfaces judge's crisp reason
  //    - Fails closed if the judge omits a claimId!
  const manuscriptReq = buildMatrixRequirementRefs([
    { title: "Organize manuscript into folders and restore deleted chapters", priority: "MUST_HAVE" },
    { title: "Offline operation without internet access", priority: "MUST_HAVE" },
  ]);
  const manuscriptDecomp = [
    {
      requirementKey: "REQ-1",
      clauses: [
        { clauseId: "REQ-1.C1", clause: "Organize manuscript into folders", kind: "capability" as const },
        { clauseId: "REQ-1.C2", clause: "Restore deleted chapters", kind: "capability" as const },
      ],
    },
    {
      requirementKey: "REQ-2",
      clauses: [
        { clauseId: "REQ-2.C1", clause: "Offline operation", kind: "capability" as const },
      ],
    },
  ];
  const scribeUrl = "https://scribe.example/features";
  const scribeSnippet = "Organize your manuscript into nested folders. Works without internet on every laptop.";
  const scribeRawAudit = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "ScribeApp",
        url: scribeUrl,
        urlKind: "official_vendor",
        summary: "Writing app",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Supports manuscript folders.",
            sourceUrl: scribeUrl,
            uncertainty: null,
            clauses: [
              { clauseId: "REQ-1.C1", clause: "Organize manuscript into folders", kind: "capability", verdict: "PROVEN", verbatimQuote: "Organize your manuscript into nested folders", sourceUrl: scribeUrl },
              { clauseId: "REQ-1.C2", clause: "Restore deleted chapters", kind: "capability", verdict: "PROVEN", verbatimQuote: "Organize your manuscript into nested folders", sourceUrl: scribeUrl },
            ],
          },
          {
            requirementKey: "REQ-2",
            status: "MET",
            evidence: "Works without internet.",
            sourceUrl: scribeUrl,
            uncertainty: null,
            clauses: [
              // Pure synonym with ZERO shared stems ("works without internet" vs "Offline operation")!
              { clauseId: "REQ-2.C1", clause: "Offline operation", kind: "capability", verdict: "PROVEN", verbatimQuote: "Works without internet on every laptop", sourceUrl: scribeUrl },
            ],
          },
        ],
      },
    ],
  });
  const scribeDraft = [
    {
      id: "s1",
      name: "ScribeApp",
      kind: "EXISTING_PRODUCT" as const,
      url: scribeUrl,
      urlKind: "official_vendor",
      pricing: null,
      summary: "Writing app",
      assessments: manuscriptReq.map((r) => ({ requirementKey: r.key, status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null })),
    },
  ];
  const pendingScribeClaims: PendingEntailmentClaim[] = [];
  validateAudit(
    scribeRawAudit,
    scribeDraft,
    manuscriptReq,
    [{ title: "ScribeApp", url: scribeUrl, snippet: scribeSnippet }],
    manuscriptDecomp,
    undefined,
    { collectPendingClaims: pendingScribeClaims },
  );
  assert.equal(pendingScribeClaims.length, 3);
  const judgePrompt = buildEntailmentJudgeUserPrompt(pendingScribeClaims);
  assert.doesNotMatch(judgePrompt, /ScribeApp|scribe\.example/);

  const parsedJudgments = parseEntailmentJudgments(
    {
      decisions: [
        { claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "Quote states nested manuscript folders." },
        { claimId: "C0:REQ-1:REQ-1.C2", decision: "REJECT", reason: "Quote mentions folders only, not restoring deleted chapters." },
        { claimId: "C0:REQ-2:REQ-2.C1", decision: "ACCEPT", reason: "'Works without internet' directly entails offline operation." },
      ],
    },
    pendingScribeClaims.map((c) => c.claimId),
  );
  const judgedScribe = validateAudit(
    scribeRawAudit,
    scribeDraft,
    manuscriptReq,
    [{ title: "ScribeApp", url: scribeUrl, snippet: scribeSnippet }],
    manuscriptDecomp,
    undefined,
    { decisions: parsedJudgments },
  )[0];
  // REQ-1 rejected with crisp semantic judge reason!
  assert.equal(judgedScribe.assessments[0].status, "UNKNOWN");
  assert.match(judgedScribe.assessments[0].uncertainty ?? "", /not restoring deleted chapters/i);
  // REQ-2 accepted via genuine synonym paraphrase!
  assert.equal(judgedScribe.assessments[1].status, "MET");

  // Omitted claimId in Pass 2b fails closed to REJECT!
  const omittedJudgments = parseEntailmentJudgments(
    { decisions: [{ claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "OK" }] },
    ["C0:REQ-1:REQ-1.C1", "C0:REQ-2:REQ-2.C1"],
  );
  assert.equal(omittedJudgments.get("C0:REQ-2:REQ-2.C1")?.decision, "REJECT");

  // Mechanical gate 3 (DENIED numeric bound): "at least 20 ms" cannot deny "< 50 ms", while "120 ms" can
  const latencyReq = buildMatrixRequirementRefs([{ title: "Search under 50 ms", priority: "MUST_HAVE" }]);
  const latencyDecomp = [{ requirementKey: "REQ-1", clauses: [{ clauseId: "REQ-1.C1", clause: "Search latency under 50 ms", kind: "measured_benchmark" as const, numericBound: { operator: "<" as const, value: 50, unit: "ms" } }] }];
  const runLatencyDenial = (quote: string) =>
    validateAudit(
      JSON.stringify({
        schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
        candidates: [{
          name: "SearchApp", url: scribeUrl, urlKind: "official_vendor", summary: "Search",
          assessments: [{
            requirementKey: "REQ-1", status: "UNMET", evidence: "Benchmark", sourceUrl: scribeUrl, uncertainty: null,
            clauses: [{ clauseId: "REQ-1.C1", clause: "Search latency under 50 ms", kind: "measured_benchmark", verdict: "DENIED", verbatimQuote: quote, sourceUrl: scribeUrl }],
          }],
        }],
      }),
      [{ ...scribeDraft[0], name: "SearchApp", assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN", source: "DOCUMENTED", evidence: null, sourceUrl: null, uncertainty: null }] }],
      latencyReq,
      [{ title: "SearchApp", url: scribeUrl, snippet: quote }],
      latencyDecomp,
    )[0].assessments[0].status;
  assert.equal(runLatencyDenial("Search latency is at least 20 ms."), "UNKNOWN");
  assert.equal(runLatencyDenial("Search latency takes 120 ms."), "UNMET");

  // 4. Follow-up query word-boundary trimming, suffix reservation, repeated-URL passage merging, resilient error handling & diagnostics
  const maxLenQuery = buildExaCandidateFollowUpQuery(
    { name: "Super Long Professional Vector Illustration Studio Deluxe Pro", url: linearityStoreUrl },
    {
      title: "iPad Vector Illustration",
      description: "iPadOS app",
      deliverable: "App",
      tags: ["vector"],
      requirements: buildMatrixRequirementRefs([
        { title: "Import Affinity Designer (.afdesign .svg .pdf .png) documents preserving editable vector paths and layers", priority: "MUST_HAVE" },
        { title: "Vector path and layer editing with non-destructive undo/redo", priority: "MUST_HAVE" },
        { title: "Strictly no generative AI tools anywhere in the application", priority: "MUST_HAVE" },
      ]),
    },
  );
  assert.ok(maxLenQuery.length <= 220);
  assert.match(maxLenQuery, /No generative AI/i);
  assert.match(maxLenQuery, /pricing comparison privacy$/);

  // End-to-end repeated-URL merge + Pass 2b entailment + draft-text-free diagnostics + graceful follow-up failure
  const repeatedUrl = "https://example-vendor.test/app";
  let exaTurn = 0;
  let llmTurn = 0;
  const loggedEvents: Array<Record<string, unknown>> = [];
  const origInfo = console.info;
  console.info = (...args: unknown[]) => {
    const first = typeof args[0] === "string" ? args[0] : "";
    if (first.startsWith("{")) {
      try {
        loggedEvents.push(JSON.parse(first) as Record<string, unknown>);
      } catch {
        // ignore non-JSON
      }
    }
  };
  try {
    const mergeAdapter = createDiscoveryProviderAdapter(async (endpoint) => {
      if (String(endpoint).includes("api.exa.ai")) {
        exaTurn++;
        if (exaTurn <= 2) {
          return Response.json({
            results: [{ title: "TestApp", url: repeatedUrl, highlights: ["Full vector path and layer editing tools."] }],
          });
        }
        return Response.json({
          results: [{ title: "TestApp", url: repeatedUrl, highlights: ["Includes non-destructive undo/redo across all edits."] }],
        });
      }
      llmTurn++;
      const payload =
        llmTurn === 1
          ? JSON.stringify({
              requirements: [{ requirementKey: "REQ-1", clauses: undoClauses.map((c) => ({ ...c, excludedSubject: null, numericBound: null })) }],
            })
          : llmTurn === 2
            ? JSON.stringify({
                schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                candidates: [{ name: "TestApp", url: repeatedUrl, urlKind: "official_vendor", summary: "Vector editor" }],
              })
            : llmTurn === 3
              ? JSON.stringify({
                  schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                  candidates: [
                    {
                      name: "TestApp",
                      url: repeatedUrl,
                      urlKind: "official_vendor",
                      summary: "Vector editor",
                      assessments: [
                        {
                          requirementKey: "REQ-1",
                          status: "MET",
                          evidence: "Vector layers and non-destructive undo/redo.",
                          sourceUrl: repeatedUrl,
                          uncertainty: null,
                          clauses: [
                            { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability", verdict: "PROVEN", verbatimQuote: "Full vector path and layer editing tools", sourceUrl: repeatedUrl },
                            { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability", verdict: "PROVEN", verbatimQuote: "Includes non-destructive undo/redo across all edits", sourceUrl: repeatedUrl },
                          ],
                        },
                      ],
                    },
                  ],
                })
              : JSON.stringify({
                  decisions: [
                    { claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "Explicitly states vector path and layer editing." },
                    { claimId: "C0:REQ-1:REQ-1.C2", decision: "ACCEPT", reason: "Explicitly states non-destructive undo/redo." },
                  ],
                });
      return Response.json({ choices: [{ message: { content: payload } }] });
    });
    const aiCfg = loadAiAssistConfig({ AI_SPEC_ASSIST_ENABLED: "true", AI_SPEC_PROVIDER: "openai", OPENAI_API_KEY: "oa" });
    const discCfg = loadAiDiscoveryConfig({ AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "exa", EXA_API_KEY: "exa" }, { aiConfig: aiCfg });
    const mergedResult = await mergeAdapter.discoverExternalSolutions(
      { title: "Secret Draft Title", description: "Private draft details", deliverable: "App", tags: ["vector"], requirements: req },
      discCfg,
      aiCfg,
    );
    assert.equal(mergedResult.candidates[0].assessments[0].status, "MET");
    const diagEvent = loggedEvents.find((e) => e.event === "ai.discovery.diagnostics");
    assert.ok(diagEvent, "Expected ai.discovery.diagnostics event");
    assert.equal(diagEvent.appendedPassages, 1);
    assert.equal(diagEvent.followUpSucceeded, 1);
    assert.equal(diagEvent.entailmentClaimsChecked, 2);
    assert.equal(diagEvent.entailmentAccepted, 2);
    assert.equal(diagEvent.entailmentRejected, 0);
    assert.doesNotMatch(JSON.stringify(diagEvent), /Secret Draft Title|Private draft details/);
  } finally {
    console.info = origInfo;
  }

  // Follow-up HTTP failure never aborts discovery
  let failExaCount = 0;
  let failLlmStep = 0;
  const resilientAdapter = createDiscoveryProviderAdapter(async (endpoint) => {
    if (String(endpoint).includes("api.exa.ai")) {
      failExaCount++;
      if (failExaCount === 3) return new Response("Rate limited", { status: 429 });
      return Response.json({ results: [{ title: "Graphic for iPad", url: graphicUrl, highlights: [graphicExact] }] });
    }
    failLlmStep++;
    const payload =
      failLlmStep === 1
        ? JSON.stringify({
            requirements: [{ requirementKey: "REQ-1", clauses: afDecomp[0].clauses.map((c) => ({ ...c, excludedSubject: null, numericBound: null })) }],
          })
        : failLlmStep === 2
          ? JSON.stringify({
              schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
              candidates: [{ name: "Graphic", url: graphicUrl, urlKind: "official_vendor", summary: "iPad vector editor" }],
            })
          : failLlmStep === 3
            ? JSON.stringify({
                schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                candidates: [{
                  name: "Graphic", url: graphicUrl, urlKind: "official_vendor", summary: "iPad vector editor",
                  assessments: [{
                    requirementKey: "REQ-1", status: "MET", evidence: "Graphic opens .afdesign files.", sourceUrl: graphicUrl, uncertainty: null,
                    clauses: [
                      { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", verdict: "PROVEN", verbatimQuote: graphicExact, sourceUrl: graphicUrl },
                      { clauseId: "REQ-1.C2", clause: "Preserve editable vector layers", kind: "capability", verdict: "PROVEN", verbatimQuote: graphicExact, sourceUrl: graphicUrl },
                    ],
                  }],
                }],
              })
            : JSON.stringify({
                decisions: [
                  { claimId: "C0:REQ-1:REQ-1.C1", decision: "ACCEPT", reason: "Explicitly opens .afdesign documents." },
                  { claimId: "C0:REQ-1:REQ-1.C2", decision: "ACCEPT", reason: "Explicitly preserves editable vector layers." },
                ],
              });
    return Response.json({ choices: [{ message: { content: payload } }] });
  });
  const aiCfg2 = loadAiAssistConfig({ AI_SPEC_ASSIST_ENABLED: "true", AI_SPEC_PROVIDER: "openai", OPENAI_API_KEY: "oa" });
  const discCfg2 = loadAiDiscoveryConfig({ AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "exa", EXA_API_KEY: "exa" }, { aiConfig: aiCfg2 });
  const resilientResult = await resilientAdapter.discoverExternalSolutions(
    { title: "iPad Vector", description: "Vector editor", deliverable: "App", tags: ["vector"], requirements: afReq },
    discCfg2,
    aiCfg2,
  );
  assert.equal(failExaCount, 3);
  assert.equal(resilientResult.candidates[0].assessments[0].status, "MET");

  // 5. "Free: Free" duplicate pricing fix, portable exports, reimport unverified history, Copy Summary caveats & banner copy
  assert.equal(formatStructuredPlan({ amount: 0, currency: null, cadence: "free", tierName: "Free", isCompleteTotal: true }), "Free");
  assert.equal(formatStructuredPlan({ amount: 0, currency: null, cadence: "free", tierName: "Free Tier", isCompleteTotal: false }), "Free (starting / incomplete total)");
  assert.equal(formatStructuredPlan({ amount: 0, currency: null, cadence: "free", tierName: "Community", isCompleteTotal: true }), "Community: Free");

  const verifiedCandidate = {
    id: "h1",
    name: "Graphic",
    kind: "EXISTING_PRODUCT" as const,
    url: graphicUrl,
    pricing: "$8.99 one-time",
    summary: "iPad vector app",
    assessments: [
      {
        requirementKey: "REQ-1",
        status: "PARTIAL" as const,
        source: "REQUESTER_CONFIRMED" as const,
        evidence: "=CMD() Editable paths and layers confirmed in docs.",
        handsOnNotes: "Opened sample V1 file on iPad Air; sublayers edited cleanly.",
        sourceUrl: graphicUrl,
        uncertainty: "Live text fidelity still needs confirmation.",
      },
    ],
  };
  const rankedVerified = rankAlternativeCandidates([verifiedCandidate], req);
  const summaryWithCaveat = formatMatrixSummaryText({ title: "iPad App", requirements: req, ranked: rankedVerified });
  assert.match(summaryWithCaveat, /# Existing Solutions Coverage Matrix: iPad App/);
  assert.match(summaryWithCaveat, /Opened sample V1 file on iPad Air/);
  assert.match(summaryWithCaveat, /Caveat: Live text fidelity still needs confirmation\./);

  const csvExport = formatMatrixExportCsv({ requirements: req, ranked: rankedVerified });
  assert.match(csvExport, /'=CMD\(\) Editable paths and layers confirmed in docs\./);
  for (const name of ["  =SUM(1)", "\n+1", "\t@cell", "＝1"]) {
    const csv = formatMatrixExportCsv({
      requirements: req,
      ranked: rankedVerified.map((entry) => ({ ...entry, candidate: { ...entry.candidate, name } })),
    });
    assert.ok(csv.includes("'" + name));
  }

  const exportedJson = buildMatrixExportJson({ title: "iPad App", requirements: req, ranked: rankedVerified });
  const reimportedWithNotes = parseAlternativesImportJson(JSON.stringify(exportedJson), req);
  assert.equal(reimportedWithNotes.ok, true);
  if (reimportedWithNotes.ok) {
    const cell = reimportedWithNotes.candidates[0].assessments[0];
    assert.equal(cell.source, "DOCUMENTED");
    assert.equal(cell.handsOnNotes, null);
    assert.equal(cell.previousObservation?.handsOnNotes, "Opened sample V1 file on iPad Air; sublayers edited cleanly.");
    assert.ok(reimportedWithNotes.warnings.some((w) => /unverified history/i.test(w)));
    assert.equal(rankAlternativeCandidates(reimportedWithNotes.candidates, req)[0].verifiedMustMet, 0);
  }

  const matrixSource = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrixSource, /Copy Summary/);
  assert.match(matrixSource, /Download JSON/);
  assert.match(matrixSource, /Download CSV/);
  assert.match(matrixSource, /to investigate/);
  assert.ok(
    matrixSource.indexOf("to investigate") < matrixSource.indexOf("<strong>Unassessed"),
    "Zero substantiated leads must also be visible for all-unknown matrices",
  );
  assert.match(matrixSource, /Source \/ Provenance/);
  assert.match(matrixSource, /0 fully supported/);
  assert.doesNotMatch(matrixSource, /has evidence for 0\//);
  assert.match(matrixSource, /Unverified imported hands-on history/);
});

test("Round 7 rejects ambiguous decisions, incomplete denials and cross-dimension benchmark denials before judging", () => {
  const id = "C0:REQ-1:REQ-1.C1";
  const decisions = parseEntailmentJudgments({ decisions: [
    { claimId: id, decision: "ACCEPT", reason: "yes" },
    { claimId: id, decision: "REJECT", reason: "no" },
  ] }, [id]);
  assert.equal(decisions.get(id)?.decision, "REJECT");
  const url = "https://vendor.example/docs";
  const requirements = buildMatrixRequirementRefs([{ title: "Search under 50 ms", priority: "MUST_HAVE" }]);
  const spec = { clauseId: "REQ-1.C1", clause: "Search under 50 ms", kind: "measured_benchmark" as const,
    numericBound: { operator: "<" as const, value: 50, unit: "ms" } };
  const run = (snippet: string, omit = false) => {
    const row = { requirementKey: "REQ-1", status: "UNMET" as const, source: "DOCUMENTED" as const,
      evidence: "Wrong prose", sourceUrl: url, uncertainty: null,
      clauses: [{ ...spec, sourceUrl: url, verbatimQuote: snippet, verdict: "DENIED" }] };
    const candidate = { id: "test", name: "Sample", kind: "EXISTING_PRODUCT" as const, url,
      urlKind: "official_vendor", summary: null, pricing: null, assessments: [row] };
    const pending: PendingEntailmentClaim[] = [];
    const result = validateAudit(JSON.stringify({ schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [candidate] }),
      [candidate], requirements, [{ title: "Sample", url, snippet }],
      [{ requirementKey: "REQ-1", clauses: omit ? [spec, { ...spec, clauseId: "REQ-1.C2" }] : [spec] }],
      undefined, { collectPendingClaims: pending });
    return [result[0].assessments[0].status, pending.length];
  };
  assert.deepEqual(run("Search takes 120 ms", true), ["UNKNOWN", 0]);
  assert.deepEqual(run("Download size is 40 MB"), ["UNKNOWN", 0]);
  assert.deepEqual(run("Search takes 120 ms"), ["UNMET", 1]);
});

test("Round 7 keeps quote qualifiers visible and strips rejected assertions from the displayed evidence", () => {
  const url = "https://sample.example/info";
  const requirements = buildMatrixRequirementRefs([{ title: "Editable text", priority: "MUST_HAVE" }]);
  const spec = { clauseId: "REQ-1.C1", clause: "Editable text", kind: "capability" as const };
  const row = { requirementKey: "REQ-1", status: "MET" as const, source: "DOCUMENTED" as const,
    evidence: "Supports editing", sourceUrl: url, uncertainty: null,
    clauses: [{ ...spec, sourceUrl: url, verbatimQuote: "Editable text", verdict: "PROVEN" }] };
  const candidate = { id: "test", name: "Sample", kind: "EXISTING_PRODUCT" as const, url,
    urlKind: "official_vendor", summary: null, pricing: null, assessments: [row] };
  const pending: PendingEntailmentClaim[] = [];
  const result = validateAudit(JSON.stringify({ schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [candidate] }),
    [candidate], requirements, [{ title: "Sample", url, snippet: "Editable text is not supported." }],
    [{ requirementKey: "REQ-1", clauses: [spec] }], undefined,
    { collectPendingClaims: pending, decisions: new Map() });
  assert.match(buildEntailmentJudgeUserPrompt(pending), /is not supported/);
  assert.equal(result[0].assessments[0].status, "UNKNOWN");
  assert.equal(result[0].assessments[0].evidence, null);
});

test("Round 7 preserves unverified history through another JSON round trip", () => {
  const requirements = buildMatrixRequirementRefs([{ title: "Offline", priority: "MUST_HAVE" }]);
  const notes = "Tried a file on a disconnected device";
  let data: unknown = { schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [{ name: "Test",
    assessments: [{ requirementKey: "REQ-1", status: "MET", handsOnNotes: notes }] }] };
  for (let i = 0; i < 2; i++) {
    const parsed = parseAlternativesImportJson(JSON.stringify(data), requirements);
    assert.ok(parsed.ok);
    const cell = parsed.candidates[0].assessments[0];
    assert.equal(cell.previousObservation?.handsOnNotes, notes);
    assert.equal(cell.source, "DOCUMENTED");
    const ranked = rankAlternativeCandidates(parsed.candidates, requirements);
    assert.equal(ranked[0].verifiedMustMet, 0);
    data = buildMatrixExportJson({ title: "Example", ranked, requirements });
  }
});

test("Round 8 fixes: open-world denial rule, multi-page clauseEvidence retention, Pass-0 exclusion follow-ups, passages CSV, and blind judge benchmark", async () => {
  // 1. Open-world DENIED rule + non-destructive property rule present in judge prompt
  assert.match(ENTAILMENT_JUDGE_SYSTEM_PROMPT, /OPEN-WORLD RULE/i);
  assert.match(ENTAILMENT_JUDGE_SYSTEM_PROMPT, /Undo\/Redo button alone does not prove non-destructive/i);

  // 2. Multi-page MET (Control #24) retains quotes & URLs from BOTH official pages in evidence, clauseEvidence, Copy Summary, JSON round-trip, and Passages CSV
  const editReq = buildMatrixRequirementRefs([
    { title: "Layer editing with non-destructive undo/redo", priority: "MUST_HAVE" },
  ]);
  const editDecomp = [
    {
      requirementKey: "REQ-1",
      clauses: [
        { clauseId: "REQ-1.C1", clause: "Independent layer editing", kind: "capability" as const },
        { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability" as const },
      ],
    },
  ];
  const editorUrl = "https://studio.example/editor";
  const historyUrl = "https://studio.example/history";
  const studioSnippets = [
    { title: "Studio Editor", url: editorUrl, snippet: "Edit layers independently with full vector controls." },
    { title: "Studio History", url: historyUrl, snippet: "Non-destructive undo and redo history across every stroke." },
  ];
  const studioDraft = {
    id: "st1",
    name: "StudioApp",
    kind: "EXISTING_PRODUCT" as const,
    url: editorUrl,
    urlKind: "official_vendor",
    pricing: null,
    summary: "Vector studio",
    assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null }],
  };
  const studioAuditRaw = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "StudioApp",
        url: editorUrl,
        urlKind: "official_vendor",
        summary: "Vector studio",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Supports layers and undo.",
            sourceUrl: editorUrl,
            uncertainty: null,
            clauses: [
              { clauseId: "REQ-1.C1", clause: "Independent layer editing", kind: "capability", verdict: "PROVEN", verbatimQuote: "Edit layers independently with full vector controls", sourceUrl: editorUrl },
              { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability", verdict: "PROVEN", verbatimQuote: "Non-destructive undo and redo history across every stroke", sourceUrl: historyUrl },
            ],
          },
        ],
      },
    ],
  });
  const studioDecisions = new Map([
    ["C0:REQ-1:REQ-1.C1", { decision: "ACCEPT" as const, reason: "Explicitly documents independent layer editing." }],
    ["C0:REQ-1:REQ-1.C2", { decision: "ACCEPT" as const, reason: "Explicitly documents non-destructive undo/redo." }],
  ]);
  const auditedStudio = validateAudit(
    studioAuditRaw,
    [studioDraft],
    editReq,
    studioSnippets,
    editDecomp,
    undefined,
    { decisions: studioDecisions },
  );
  const studioCell = auditedStudio[0].assessments[0];
  assert.equal(studioCell.status, "MET");
  // BOTH pages' quotes survive in evidence AND BOTH URLs survive in clauseEvidence!
  assert.match(studioCell.evidence ?? "", /Edit layers independently/);
  assert.match(studioCell.evidence ?? "", /Non-destructive undo and redo history/);
  assert.equal(studioCell.clauseEvidence?.length, 2);
  assert.equal(studioCell.clauseEvidence?.[0].sourceUrl, editorUrl);
  assert.equal(studioCell.clauseEvidence?.[1].sourceUrl, historyUrl);

  // Copy Summary includes BOTH distinct URLs; JSON export round-trips clauseEvidence; Passages CSV emits 2 rows
  const rankedStudio = rankAlternativeCandidates(auditedStudio, editReq);
  const summaryMulti = formatMatrixSummaryText({ title: "Studio Spec", requirements: editReq, ranked: rankedStudio });
  assert.match(summaryMulti, /\[https:\/\/studio\.example\/editor\] \[https:\/\/studio\.example\/history\]/);

  const exportedStudio = buildMatrixExportJson({ title: "Studio Spec", requirements: editReq, ranked: rankedStudio });
  assert.equal(exportedStudio.candidates[0].assessments[0].clauseEvidence?.length, 2);
  const reimportedStudio = parseAlternativesImportJson(JSON.stringify(exportedStudio), editReq);
  const large = JSON.stringify({ ...exportedStudio, title: "x".repeat(65_000) });
  assert.equal(parseAlternativesImportJson(large, editReq).ok, false);
  assert.equal(parseAlternativesImportJson(large, editReq, { allowDetailedExport: true }).ok, true);
  const tooLarge = large.replace("x".repeat(65_000), "ñ".repeat(530_000));
  assert.equal(parseAlternativesImportJson(tooLarge, editReq, { allowDetailedExport: true }).ok, false);
  assert.ok(reimportedStudio.ok);
  assert.equal(reimportedStudio.candidates[0].assessments[0].clauseEvidence?.length, 2);
  assert.equal(reimportedStudio.candidates[0].assessments[0].clauseEvidence?.[1].sourceUrl, historyUrl);

  const passagesCsv = formatMatrixPassagesCsv({ requirements: editReq, ranked: rankedStudio });
  const csvLines = passagesCsv.split("\r\n");
  assert.equal(csvLines.length, 3); // header + 2 clause passage rows
  assert.match(csvLines[1], /REQ-1\.C1.*https:\/\/studio\.example\/editor/);
  assert.match(csvLines[2], /REQ-1\.C2.*https:\/\/studio\.example\/history/);

  // enforceRetrievedSourceUrls strips untrusted URLs inside clauseEvidence too
  const tamperedClause = enforceRetrievedSourceUrls(
    [
      {
        ...auditedStudio[0],
        assessments: [
          {
            ...studioCell,
            clauseEvidence: [
              { clauseId: "REQ-1.C1", clause: "Independent layer editing", verdict: "PROVEN", quote: "Fake", sourceUrl: "https://other-vendor.example/page", reason: null },
            ],
          },
        ],
      },
    ],
    studioSnippets,
  );
  assert.equal(tamperedClause[0].assessments[0].clauseEvidence?.[0].sourceUrl, null);
  assert.equal(tamperedClause[0].assessments[0].clauseEvidence?.[0].verdict, "UNPROVEN");

  // Deduplicated uncertainty reason when multiple claims are omitted by judge
  const omittedAll = validateAudit(
    studioAuditRaw,
    [studioDraft],
    editReq,
    studioSnippets,
    editDecomp,
    undefined,
    { decisions: parseEntailmentJudgments({ decisions: [] }, ["C0:REQ-1:REQ-1.C1", "C0:REQ-1:REQ-1.C2"]) },
  )[0].assessments[0];
  assert.equal(omittedAll.status, "UNKNOWN");
  assert.equal(omittedAll.uncertainty, "Entailment check omitted this claim.");

  // 3. Pass-0 negative_exclusion drives follow-up query instead of accidentally matching "without flattening"
  const trialCReqs = buildMatrixRequirementRefs([
    { title: "Open existing Affinity Designer (.afdesign) files directly on iPad retaining editable layers", priority: "MUST_HAVE" },
    { title: "Save and reopen projects locally without flattening layers", priority: "MUST_HAVE" },
    { title: "No generative AI features anywhere in the application", priority: "MUST_HAVE" },
  ]);
  const trialCDecomp = [
    { requirementKey: "REQ-1", clauses: [{ clauseId: "REQ-1.C1", clause: "Open .afdesign files", kind: "capability" as const }] },
    { requirementKey: "REQ-2", clauses: [{ clauseId: "REQ-2.C1", clause: "Save locally without flattening layers", kind: "capability" as const }] },
    { requirementKey: "REQ-3", clauses: [{ clauseId: "REQ-3.C1", clause: "No generative AI features", kind: "negative_exclusion" as const, excludedSubject: "generative ai" }] },
  ];
  const trialCInput = {
    title: "iPad Vector Illustration",
    description: "- **Platform / device & input:** iPad with Apple Pencil",
    deliverable: "iPadOS app",
    tags: ["vector"],
    requirements: trialCReqs,
  };
  const followUpWithDecomp = buildExaCandidateFollowUpQuery(
    { name: "Linearity Curve", url: "https://www.linearity.io/curve/" },
    trialCInput,
    trialCDecomp,
  );
  assert.match(followUpWithDecomp, /No generative AI features/i);
  assert.doesNotMatch(followUpWithDecomp, /without flattening/i);

  // Even without Pass-0 decomposition, fallback skips "without flattening" and picks REQ-3!
  const followUpFallback = buildExaCandidateFollowUpQuery(
    { name: "Linearity Curve", url: "https://www.linearity.io/curve/" },
    trialCInput,
  );
  assert.match(followUpFallback, /No generative AI/i);
  assert.doesNotMatch(followUpFallback, /without flattening/i);

  // Initial Exa Query #2 focuses cleanly on Must-Have #1 + extensions without clipping mid-word
  const [, exaQ2] = buildExaQueriesFromSpec(trialCInput);
  assert.match(exaQ2, /\.afdesign/);
  assert.match(exaQ2, /official features documentation pricing$/);

  // 4. Standalone blind judge benchmark helper strips labels/expected answers and scores errors accurately
  // @ts-expect-error ESM CLI script without .d.ts declaration file
  const evalMod = await import("../scripts/eval-entailment-judge.mjs");
  const blinded = evalMod.buildBlindedJudgeBatch(evalMod.BUILTIN_BLIND_JUDGE_CASES);
  assert.equal(blinded.claims.length, evalMod.BUILTIN_BLIND_JUDGE_CASES.length);
  assert.doesNotMatch(blinded.promptJson, /"expected"|"caseId"|"domain"|denial-triad/);
  assert.ok(blinded.claims.every((c: { claimId: string }) => /^CLM-[0-9a-f]{12}$/.test(c.claimId)));

  const perfectMap = new Map<string, { decision: "ACCEPT" | "REJECT"; reason: string }>();
  for (const [opaqueId, truth] of blinded.truthByOpaqueId.entries()) {
    perfectMap.set(opaqueId, { decision: truth.expected, reason: "Verified." });
  }
  const perfectScore = evalMod.scoreJudgeDecisions(perfectMap, blinded.truthByOpaqueId);
  assert.equal(perfectScore.accuracy, 1);
  assert.equal(perfectScore.falsePasses, 0);
  assert.equal(perfectScore.falseDenials, 0);

  // Verify UI wires Clause-Level Audit Breakdown in ExistingSolutionsMatrix.tsx
  const matrixSource = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrixSource, /Clause-Level Audit Breakdown/);
});

test("Round 8 scores absent, duplicate and invalid judgments as abstentions, not correct rejections", async () => {
  // @ts-expect-error ESM benchmark runner
  const evaluation = await import("../scripts/eval-entailment-judge.mjs");
  const truth = new Map(["omit", "dup", "bad"].map(id => [id, evaluation.BUILTIN_BLIND_JUDGE_CASES[0]]));
  const decisions = parseEntailmentJudgments({ decisions: [
    { claimId: "dup", decision: "ACCEPT", reason: "yes" },
    { claimId: "dup", decision: "REJECT", reason: "no" },
    { claimId: "bad", decision: "OTHER", reason: "invalid" },
  ] }, [...truth.keys()]);
  const result = evaluation.scoreJudgeDecisions(decisions, truth);
  assert.equal(result.abstentions, 3);
  assert.equal(result.exactMatches, 0);
  assert.equal(result.accuracy, 0);
  const batch = evaluation.buildBlindedJudgeBatch([{
    ...evaluation.BUILTIN_BLIND_JUDGE_CASES[0], name: "Example Studio",
    verbatimQuote: "EXAMPLE STUDIO imports .ai files", leadingContext: "See https://vendor.example/app",
  }]);
  assert.doesNotMatch(batch.promptJson, /example studio|https:|vendor\.example/i);
  assert.match(batch.promptJson, /imports .ai files/);
});

test("Round 8 drops unsupported nested proof and does not invent passage verdicts for legacy cells", () => {
  const url = "https://studio.example/editor";
  const refs = buildMatrixRequirementRefs([{ title: "Edit layers", priority: "MUST_HAVE" }]);
  const cell = { requirementKey: "REQ-1", status: "MET" as const, source: "DOCUMENTED" as const,
    evidence: "Edit layers independently.", sourceUrl: url, uncertainty: null };
  const candidate = { id: "id", name: "Studio", kind: "EXISTING_PRODUCT" as const, url,
    pricing: null, summary: null, assessments: [cell] };
  const legacy = formatMatrixPassagesCsv({ requirements: refs, ranked: rankAlternativeCandidates([candidate], refs) });
  assert.doesNotMatch(legacy, /,PROVEN,|Edit layers independently/);
  for (const sourceUrl of [null, "https://unrelated.example/", url]) {
    const cl = { clause: "Edit layers", verdict: "PROVEN" as const, quote: "Not in the passage", sourceUrl, reason: "Unsupported reason" };
    const checked = enforceRetrievedSourceUrls([{ ...candidate, assessments: [{ ...cell, clauseEvidence: [cl] }] }],
      [{ url, title: "Studio", snippet: cell.evidence }])[0].assessments[0];
    assert.equal(checked.status, "UNKNOWN");
    assert.equal(checked.clauseEvidence?.[0].verdict, "UNPROVEN");
    assert.doesNotMatch(JSON.stringify(checked), /Unsupported reason|unrelated\.example|Not in the passage/);
  }
});

test("Round 8 reserves query space for the device and mandatory exclusions ahead of optional ones", () => {
  const requirements = buildMatrixRequirementRefs([
    { title: "Import .layout .canvas .vector .drawing files with layers retaining independent edits and masks for every object", priority: "MUST_HAVE" },
    { title: "No account", priority: "NICE_TO_HAVE" },
    { title: "No external processing", priority: "MUST_HAVE" },
  ]);
  const input = { title: "An extremely long product name for professional creative and technical illustrations",
    description: "- **Platform / device & input:** Linux desktop", deliverable: "App", tags: [], requirements };
  const [, query] = buildExaQueriesFromSpec(input);
  assert.match(query, /Linux desktop/);
  assert.ok(query.length <= 220);
  const follow = buildExaCandidateFollowUpQuery({ name: "Long product name and several additional words for a studio suite" }, input,
    requirements.slice(1).map(r => ({ requirementKey: r.key, clauses: [{ clauseId: r.key + ".C1", kind: "negative_exclusion", clause: r.title }] })));
  assert.match(follow, /No external processing/);
  assert.doesNotMatch(follow, /No account/);
  assert.ok(follow.length <= 220);
});
