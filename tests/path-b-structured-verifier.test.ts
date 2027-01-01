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
  buildExaCandidateFollowUpQuery,
  buildExaQueriesFromSpec,
  CANDIDATE_EXTRACTION_RESPONSE_SCHEMA,
  createDiscoveryProviderAdapter,
  DECOMPOSER_RESPONSE_SCHEMA,
  enforceRetrievedSourceUrls,
  extractNumericBoundsFromRequirement,
  inferPhysicalUnitFamily,
  isNumericBoundWeakened,
  isTrustedCandidateSourceUrl,
  normalizeExcludedSubject,
  parseRequirementDecomposition,
  quoteAppearsInPassage,
  quoteContradictsClause,
  quoteExcludesSubject,
  quoteExpressesExclusion,
  quoteMatchesNumericBound,
  quoteSupportsCapabilityClause,
  resolveGeminiThinkingBudget,
  resolveGeminiThinkingConfig,
  validateAudit,
  VERIFIER_RESPONSE_SCHEMA,
} from "../src/lib/ai/discovery-providers.ts";
import {
  ALTERNATIVES_SCHEMA_VERSION,
  buildMatrixExportJson,
  buildMatrixRequirementRefs,
  evaluateCandidateBudgetFit,
  formatMatrixExportCsv,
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
    const payload = llmCallIndex === 1 ? pass0Json : llmCallIndex === 2 ? pass1Json : pass2Json;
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
  assert.equal(llmCallIndex, 3);
  // Pass 0 is blind: never sees vendor snippets or URLs
  assert.match(llmSystemPrompts[0], /BEFORE seeing any vendor or product evidence/i);
  assert.doesNotMatch(llmUserPrompts[0], /citevault\.example/i);
  // Pass 1 is slim identity-only extraction
  assert.match(llmSystemPrompts[1], /Do NOT include an `assessments` array/i);
  // Pass 2 receives Pass 0's mandatory clause checklist
  assert.match(llmSystemPrompts[2], /strict adversarial auditor/i);
  assert.match(llmUserPrompts[2], /REQ-2\.C1/);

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
      let content = calls === 1 ? pass0 : calls === 2 ? slimPass1 : draft;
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
    const expectedCalls = mode === "no-pages" || mode === "bad-decomp" ? 1 : 3;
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
          : auditPayload;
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
    ]);
    assert.equal(result.candidates[0].assessments[0].status, "MET");
    assert.deepEqual(
      loggedUsage.map((u) => [u.stage, u.model, u.requestedModel]),
      [
        ["decomposition", null, "gemini-3.5-flash-lite"],
        ["extraction", "gemini-3.5-flash-lite-001", "gemini-3.5-flash-lite"],
        ["verification", "gemini-3.8-flash-001", "gemini-3.8-flash"],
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

  // A fast result on a smaller corpus cannot establish the specified benchmark.
  assert.equal(auditOne(
    latencyReq, weakenedDecomp, "Search latency measured at 12 ms on 100 references.",
    { clauseId: "REQ-1.C1", clause: "Search latency", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Search latency measured at 12 ms on 100 references", sourceUrl: url },
  ), "UNKNOWN");

  for (const [title, clause, verbatimQuote, kind, excludedSubject] of [
    ["SVG import and export", "Export SVG", "Export artwork to SVG", "capability", null],
    ["No telemetry or mandatory cloud account", "No cloud account", "No cloud account is required", "negative_exclusion", "cloud account"],
    ["Low-latency stylus response", "Stylus latency", "Menu animations take 9 ms", "measured_benchmark", null],
    ["Search latency under 50 ms", "Search latency", "Animation duration measured at 12 ms", "measured_benchmark", null],
  ] as const) {
    const reqs = buildMatrixRequirementRefs([{ title, priority: "MUST_HAVE" }]);
    const spec = { clauseId: "REQ-1.C1", clause, kind, excludedSubject: excludedSubject ?? undefined, numericBound: null };
    assert.equal(auditOne(reqs, [{ requirementKey: "REQ-1", clauses: [spec] }], verbatimQuote,
      { ...spec, verdict: "PROVEN", verbatimQuote, sourceUrl: url }), "UNKNOWN", title);
  }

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

test("Round 6 fixes: editable-layer wording, flattened traps, store<->vendor identity linking, contradiction checks, Exa follow-up, Free: Free, and exports", async () => {
  // 1. Editable-layer import wording (Graphic's real page + paraphrase) passes MET while flattened/rasterized traps fail closed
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
  const auditGraphic = (snippet: string, quote: string) =>
    validateAudit(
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
                status: "MET",
                evidence: "Documented on Graphic product page.",
                sourceUrl: graphicUrl,
                uncertainty: null,
                clauses: [
                  { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", verdict: "PROVEN", verbatimQuote: quote, sourceUrl: graphicUrl },
                  { clauseId: "REQ-1.C2", clause: "Preserve editable vector layers", kind: "capability", verdict: "PROVEN", verbatimQuote: quote, sourceUrl: graphicUrl },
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
      [{ title: "Graphic for iPad", url: graphicUrl, snippet }],
      afDecomp,
    )[0].assessments[0];

  // Exact real-world wording from Graphic ("with editable vector paths, layers, and text") -> MET
  const graphicExact = "Open .af and .afdesign documents with editable vector paths, layers, and text.";
  assert.equal(auditGraphic(graphicExact, graphicExact).status, "MET");

  // Paraphrase ("retaining editable vector paths, layers, and text") -> MET
  const graphicParaphrase = "Open .af and .afdesign documents retaining editable vector paths, layers, and text.";
  assert.equal(auditGraphic(graphicParaphrase, graphicParaphrase).status, "MET");

  // Synthetic flattened-image trap ("retained as a single flattened image") -> UNKNOWN with contradiction flag!
  const flattenedTrap = "Opens .afdesign files. Layers are retained as a single flattened image.";
  const flattenedCell = auditGraphic(flattenedTrap, flattenedTrap);
  assert.equal(flattenedCell.status, "UNKNOWN");
  assert.match(flattenedCell.uncertainty ?? "", /Contradictory quote for: Preserve editable vector layers/i);

  // Synthetic non-editable rasterized trap -> UNKNOWN!
  const rasterTrap = "Opens .afdesign files and imports layers as non-editable rasterized artwork.";
  assert.equal(auditGraphic(rasterTrap, rasterTrap).status, "UNKNOWN");

  // 2. Verified multi-domain official identity linking (App Store <-> official vendor host)
  const linearityStoreUrl = "https://apps.apple.com/us/app/linearity-curve/id1219074514";
  const linearityCompUrl = "https://www.linearity.io/comparison/affinity-designer/";
  const linearityPricingUrl = "https://www.linearity.io/pricing/";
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
  // Reverse direction (vendor host primary -> official store citation) also trusted when store links back to vendor host
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityPricingUrl,
      linearityStoreUrl,
      linearityStorePassage,
    ),
    true,
  );
  // Without an explicit developer link in the listing, store <-> host linking MUST fail closed (zero hardcoded IDs!)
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
  // Competitor domain, unrelated host, or directory domain MUST be rejected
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

  // Linearity Curve App Store candidate citing official linearity.io Affinity denial -> UNMET!
  const denialQuote = "Linearity Curve does not support opening .afdesign or Affinity Designer files.";
  const linearitySnippets = [
    { title: "Linearity Curve on the App Store", url: linearityStoreUrl, snippet: linearityStorePassage },
    { title: "Linearity Curve vs Affinity Designer", url: linearityCompUrl, snippet: `${denialQuote} Vector brushes do not support bitmap textures.` },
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
  const runLinearityAudit = (quote: string, sourceUrl = linearityCompUrl) =>
    validateAudit(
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
                sourceUrl,
                uncertainty: null,
                clauses: [
                  { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", verdict: "DENIED", verbatimQuote: quote, sourceUrl },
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

  const deniedLinearity = runLinearityAudit(denialQuote);
  assert.equal(deniedLinearity.assessments[0].status, "UNMET");
  assert.equal(deniedLinearity.assessments[0].sourceUrl, linearityCompUrl);
  // Companion official pricing page preserves isCompleteTotal = true in enforceRetrievedSourceUrls
  const enforcedLinearity = enforceRetrievedSourceUrls([deniedLinearity], linearitySnippets);
  assert.equal(enforcedLinearity[0].plan?.isCompleteTotal, true);
  assert.equal(enforcedLinearity[0].assessments[0].status, "UNMET");

  // 3. Unrelated brush sentence offered as DENIED MUST fail closed to UNKNOWN (never false UNMET!)
  const unrelatedBrush = "Vector brushes do not support bitmap textures.";
  assert.equal(
    quoteContradictsClause(unrelatedBrush, "Import .afdesign files", afReq[0].title, "capability", "", null),
    false,
  );
  assert.equal(runLinearityAudit(unrelatedBrush).assessments[0].status, "UNKNOWN");

  // Negative exclusion DENIED requires affirming the excluded subject (never a negation!)
  assert.equal(
    quoteContradictsClause("No telemetry is collected.", "No telemetry", "No telemetry", "negative_exclusion", "telemetry", null),
    false,
  );
  assert.equal(
    quoteContradictsClause("Collects usage telemetry by default.", "No telemetry", "No telemetry", "negative_exclusion", "telemetry", null),
    true,
  );

  // 4. Targeted per-candidate Exa follow-up query & graceful error handling
  const followUpQuery = buildExaCandidateFollowUpQuery(
    { name: "Linearity Curve", url: linearityStoreUrl },
    {
      title: "iPad Vector Illustration",
      description: "- **Platform / device & input:** iPad with Apple Pencil",
      deliverable: "iPadOS app",
      tags: ["vector"],
      requirements: afReq,
    },
  );
  assert.match(followUpQuery, /"Linearity Curve"/);
  assert.match(followUpQuery, /\.afdesign/);

  // Follow-up failure never aborts discovery; initial snippets still verify cleanly
  let exaCount = 0;
  let llmStep = 0;
  const resilientAdapter = createDiscoveryProviderAdapter(async (endpoint) => {
    if (String(endpoint).includes("api.exa.ai")) {
      exaCount++;
      if (exaCount === 3) {
        return new Response("Rate limited", { status: 429 });
      }
      return Response.json({
        results: [{ title: "Graphic for iPad", url: graphicUrl, highlights: [graphicExact] }],
      });
    }
    llmStep++;
    const payload =
      llmStep === 1
        ? JSON.stringify({
            requirements: [
              {
                requirementKey: "REQ-1",
                clauses: [
                  { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability", excludedSubject: null, numericBound: null },
                  { clauseId: "REQ-1.C2", clause: "Preserve editable vector layers", kind: "capability", excludedSubject: null, numericBound: null },
                ],
              },
            ],
          })
        : llmStep === 2
          ? JSON.stringify({
              schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
              candidates: [{ name: "Graphic", url: graphicUrl, urlKind: "official_vendor", summary: "iPad vector editor" }],
            })
          : JSON.stringify({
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
                      status: "MET",
                      evidence: "Graphic opens .afdesign files with editable layers.",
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
            });
    return Response.json({ choices: [{ message: { content: payload } }] });
  });
  const aiCfg = loadAiAssistConfig({ AI_SPEC_ASSIST_ENABLED: "true", AI_SPEC_PROVIDER: "openai", OPENAI_API_KEY: "oa" });
  const discCfg = loadAiDiscoveryConfig({ AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "exa", EXA_API_KEY: "exa" }, { aiConfig: aiCfg });
  const resilientResult = await resilientAdapter.discoverExternalSolutions(
    { title: "iPad Vector", description: "Vector editor", deliverable: "App", tags: ["vector"], requirements: afReq },
    discCfg,
    aiCfg,
  );
  assert.equal(exaCount, 3);
  assert.equal(resilientResult.candidates[0].assessments[0].status, "MET");

  // 5. "Free: Free" duplicate pricing label fix
  assert.equal(
    formatStructuredPlan({ amount: 0, currency: null, cadence: "free", tierName: "Free", isCompleteTotal: true }),
    "Free",
  );
  assert.equal(
    formatStructuredPlan({ amount: 0, currency: null, cadence: "free", tierName: "Free Tier", isCompleteTotal: false }),
    "Free (starting / incomplete total)",
  );
  assert.equal(
    formatStructuredPlan({ amount: 0, currency: null, cadence: "free", tierName: "Community", isCompleteTotal: true }),
    "Community: Free",
  );

  // 6. Portable Matrix exports (Summary text, JSON, CSV with formula-injection protection) + UI wiring
  const exportCandidates = [
    {
      ...enforcedLinearity[0],
      assessments: [
        {
          requirementKey: "REQ-1",
          status: "UNMET" as const,
          source: "DOCUMENTED" as const,
          evidence: "=CMD() Official comparison page denies .afdesign import.",
          sourceUrl: linearityCompUrl,
          uncertainty: null,
        },
      ],
    },
  ];
  const rankedExport = rankAlternativeCandidates(exportCandidates, afReq);
  const summaryText = formatMatrixSummaryText({ title: "iPad Vector App", requirements: afReq, ranked: rankedExport });
  assert.match(summaryText, /# Existing Solutions Coverage Matrix: iPad Vector App/);
  assert.match(summaryText, /1\. Linearity Curve/);
  assert.match(summaryText, /REQ-1 \(MUST\).*UNMET/);

  const jsonExport = buildMatrixExportJson({
    title: "iPad Vector App",
    requirements: afReq,
    ranked: rankedExport,
    exportedAt: "2027-01-01T00:00:00.000Z",
  });
  assert.equal(jsonExport.schemaVersion, ALTERNATIVES_SCHEMA_VERSION);
  assert.equal(jsonExport.candidates[0].score.mustUnmet, 1);
  // Exported JSON round-trips cleanly through the strict importer!
  const reimported = parseAlternativesImportJson(JSON.stringify(jsonExport), afReq);
  assert.equal(reimported.ok, true);

  const csvExport = formatMatrixExportCsv({ requirements: afReq, ranked: rankedExport });
  assert.match(csvExport, /^Candidate,Candidate URL,Pricing,Rejected,Requirement Key,/);
  // Leading '=' in evidence is neutralized with a leading apostrophe against spreadsheet formula injection
  assert.match(csvExport, /'=CMD\(\) Official comparison page denies \.afdesign import\./);

  for (const name of ["  =SUM(1)", "\n+1", "\t@cell", "＝1"]) {
    const csv = formatMatrixExportCsv({ requirements: afReq, ranked: rankedExport.map(entry =>
      ({ ...entry, candidate: { ...entry.candidate, name } })) });
    assert.ok(csv.includes("'" + name));
  }

  const matrixSource = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrixSource, /Copy Summary/);
  assert.match(matrixSource, /Download JSON/);
  assert.match(matrixSource, /Download CSV/);
  assert.match(matrixSource, /to investigate/);
  assert.ok(matrixSource.indexOf("to investigate") < matrixSource.indexOf("<strong>Unassessed"),
    "Zero substantiated leads must also be visible for all-unknown matrices");
  assert.match(matrixSource, /Source \/ Provenance/);
});

test("four mandatory Affinity clauses distinguish editable import, missing evidence and denial", () => {
  const requirements = buildMatrixRequirementRefs([{
    title: "Import .afdesign files with editable vector paths, layers and text", priority: "MUST_HAVE",
  }]);
  const specs = ["Import .afdesign files", "Editable vector paths", "Editable layers", "Editable text"]
    .map((clause, i) => ({ clause, clauseId: "REQ-1.C" + (i + 1), kind: "capability" as const }));
  const graphic = "https://www.graphic.com/ipad";
  const store = "https://apps.apple.com/us/app/linearity-curve-graphic-art/id1219074514";
  const vendor = "https://www.linearity.io/comparison/affinity-designer/";
  const editable = "Open .af and .afdesign documents with editable vector paths, layers, and text.";
  const denial = "Affinity files aren't currently supported for direct import";
  function evaluate(quote: string, count = 4, status = "MET", url = graphic, sourceUrl = url) {
    const name = url === graphic ? "Graphic" : "Linearity Curve";
    const draft = { id: "one", name, url, urlKind: url === store ? "official_store" : "official_vendor",
      summary: "Vector editor", kind: "EXISTING_PRODUCT" as const, pricing: null,
      assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const,
        evidence: null, sourceUrl: null, uncertainty: null }] };
    const clauses = specs.map((spec,i) => ({ ...spec, sourceUrl, verbatimQuote: i < count ? quote : null,
      verdict: i >= count ? "UNPROVEN" : status === "UNMET" ? "DENIED" : "PROVEN" }));
    const candidate = { ...draft, assessments: [{ requirementKey: "REQ-1", status, sourceUrl,
      evidence: "Vendor documentation", uncertainty: null, clauses }] };
    const testSnippets = [{ title: name, url: sourceUrl, snippet: quote }];
    if (url === store && sourceUrl !== store) {
      testSnippets.push({
        title: "Linearity Curve on the App Store",
        url: store,
        snippet: "Linearity Curve vector illustration. Developer Website: https://www.linearity.io",
      });
    }
    return validateAudit(JSON.stringify({ schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [candidate] }),
      [draft], requirements, testSnippets,
      [{ requirementKey: "REQ-1", clauses: specs }])[0].assessments[0].status;
  }
  assert.equal(evaluate(editable), "MET");
  assert.equal(evaluate(editable.replace("with", "retaining")), "MET");
  assert.equal(evaluate(editable, 3), "UNKNOWN");
  assert.equal(evaluate(editable, 1), "UNKNOWN");
  assert.equal(evaluate(editable, 2, "PARTIAL"), "PARTIAL");
  assert.equal(evaluate("Opens .afdesign files. Layers are retained as a single flattened image."), "UNKNOWN");
  assert.equal(evaluate(denial, 1, "UNMET", vendor), "UNMET");
  assert.equal(evaluate(denial, 1, "UNMET", store, vendor), "UNMET");
  assert.equal(evaluate(denial, 1, "UNMET", store), "UNMET");
  assert.equal(evaluate("Vector brushes do not support bitmap textures.", 1, "UNMET", store, vendor), "UNKNOWN");
  assert.equal(evaluate("Cannot export .afdesign files.", 1, "UNMET", store, vendor), "UNKNOWN");
  assert.equal(evaluate(denial, 1, "UNMET", store.replace("1219074514", "1522113334"), vendor), "UNKNOWN");
  assert.equal(evaluate("Editable layers are available.", 4), "UNKNOWN");
});

test("a denial needs a contradiction of the requested measurement or exclusion", () => {
  const denied = (text: string) => quoteContradictsClause(text, "Search latency", "Search 100,000 references under 50 ms",
    "measured_benchmark", "", { operator: "<", value: 50, unit: "ms" });
  assert.equal(denied("Search latency is at least 20 ms on 100k references"), false);
  assert.equal(denied("Startup takes 120 ms on 100k references"), false);
  assert.equal(denied("Search takes 120 ms on 100 references"), false);
  assert.equal(denied("Search takes 120 ms on 100k references"), true);
  assert.equal(quoteContradictsClause("Read our telemetry policy", "No telemetry", "No telemetry",
    "negative_exclusion", "telemetry", null), false);
});

test("Round 7 fixes: zero hardcoded IDs, attribution stripping on UNKNOWN, domain-agnostic clause support, follow-up merging, diagnostics, and reimport history", async () => {
  // 0. Static invariant: zero hardcoded App Store IDs in discovery-providers.ts
  const providersSource = readFileSync(
    path.join(process.cwd(), "src/lib/ai/discovery-providers.ts"),
    "utf8",
  );
  assert.doesNotMatch(providersSource, /1219074514/);
  assert.doesNotMatch(providersSource, /reviewedListings/);

  // 1. P1 Attribution: wrong-product and wrong-edition store URLs MUST NOT survive UNKNOWN downgrade
  const req = buildMatrixRequirementRefs([
    { title: "Vector path and layer editing with non-destructive undo/redo", priority: "MUST_HAVE" },
  ]);
  const linearityStore = "https://apps.apple.com/us/app/linearity-curve/id1219074514";
  const graphicUrl = "https://www.graphic.com/ipad";
  const amadineIpad = "https://apps.apple.com/us/app/amadine-vector-design-and-art/id1339199390";
  const amadineMac = "https://apps.apple.com/us/app/amadine-vector-design-art/id1339198386";
  const snippets = [
    { title: "Linearity Curve", url: linearityStore, snippet: "Vector design on iPad." },
    { title: "Graphic for iPad", url: graphicUrl, snippet: "Vector paths and layer editing on iPad." },
    { title: "Amadine for iPad", url: amadineIpad, snippet: "Vector drawing app for iPad." },
    { title: "Amadine for Mac", url: amadineMac, snippet: "Vector drawing app for macOS." },
  ];
  const wrongProductDraft = {
    id: "lin",
    name: "Linearity Curve",
    kind: "EXISTING_PRODUCT" as const,
    url: linearityStore,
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
          url: linearityStore,
          urlKind: "official_store",
          summary: "iPad vector app",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "UNKNOWN",
              evidence: "Graphic supports vector paths and layers.",
              sourceUrl: graphicUrl,
              uncertainty: "Needs confirmation.",
              clauses: [{ clause: "Vector layers", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null }],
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
              clauses: [{ clause: "Vector layers", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null }],
            },
          ],
        },
      ],
    }),
    [wrongProductDraft, wrongEditionDraft],
    req,
    snippets,
  );
  assert.equal(misattributedAudit[0].assessments[0].status, "UNKNOWN");
  assert.equal(misattributedAudit[0].assessments[0].sourceUrl, null);
  assert.equal(misattributedAudit[0].assessments[0].evidence, null);
  assert.equal(misattributedAudit[1].assessments[0].status, "UNKNOWN");
  assert.equal(misattributedAudit[1].assessments[0].sourceUrl, null);
  assert.equal(misattributedAudit[1].assessments[0].evidence, null);

  // Final filtering (enforceRetrievedSourceUrls) independently strips wrong-product & wrong-edition URLs too!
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
    snippets,
  );
  assert.equal(enforcedStripped[0].assessments[0].sourceUrl, null);
  assert.equal(enforcedStripped[0].assessments[0].evidence, null);
  assert.equal(enforcedStripped[1].assessments[0].sourceUrl, null);
  assert.equal(enforcedStripped[1].assessments[0].evidence, null);

  // 2. P1 Domain-agnostic direct clause support (all 7 Round 7 offline controls!)
  // Control A: Complete Graphic statement with 4 clauses proven, model cautiously returns PARTIAL -> stays PARTIAL with conflict note
  const afReq = buildMatrixRequirementRefs([
    { title: "Import .afdesign files with editable vector paths, layers and text", priority: "MUST_HAVE" },
  ]);
  const afClauses = [
    { clauseId: "REQ-1.C1", clause: "Import .afdesign files", kind: "capability" as const },
    { clauseId: "REQ-1.C2", clause: "Editable vector paths", kind: "capability" as const },
    { clauseId: "REQ-1.C3", clause: "Editable layers", kind: "capability" as const },
    { clauseId: "REQ-1.C4", clause: "Editable text", kind: "capability" as const },
  ];
  const runMultiClause = (
    reqs: ReturnType<typeof buildMatrixRequirementRefs>,
    clausesSpec: Array<{ clauseId: string; clause: string; kind: "capability" }>,
    quote: string,
    status: "MET" | "PARTIAL" = "MET",
  ) => {
    const appUrl = "https://example-vendor.test/features";
    const draft = {
      id: "v1",
      name: "TestApp",
      kind: "EXISTING_PRODUCT" as const,
      url: appUrl,
      urlKind: "official_vendor",
      pricing: null,
      summary: "App",
      assessments: [{ requirementKey: "REQ-1", status: "UNKNOWN" as const, source: "DOCUMENTED" as const, evidence: null, sourceUrl: null, uncertainty: null }],
    };
    return validateAudit(
      JSON.stringify({
        schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
        candidates: [
          {
            name: "TestApp",
            url: appUrl,
            urlKind: "official_vendor",
            summary: "App",
            assessments: [
              {
                requirementKey: "REQ-1",
                status,
                evidence: "Documented on vendor page.",
                sourceUrl: appUrl,
                uncertainty: null,
                clauses: clausesSpec.map((s) => ({
                  ...s,
                  verdict: "PROVEN",
                  verbatimQuote: quote,
                  sourceUrl: appUrl,
                })),
              },
            ],
          },
        ],
      }),
      [draft],
      reqs,
      [{ title: "TestApp Features", url: appUrl, snippet: quote }],
      [{ requirementKey: "REQ-1", clauses: clausesSpec }],
    )[0].assessments[0];
  };

  const fullGraphicQuote = "Open .af and .afdesign documents with editable vector paths, layers, and text.";
  const cautiousPartial = runMultiClause(afReq, afClauses, fullGraphicQuote, "PARTIAL");
  assert.equal(cautiousPartial.status, "PARTIAL");
  assert.match(cautiousPartial.uncertainty ?? "", /Verifier rated Partial even though all mandatory clauses/i);

  // Control B: Editable layers only (no path or text proof) -> withheld (UNKNOWN)
  assert.equal(
    runMultiClause(afReq, afClauses, "Open .afdesign documents with editable layers.").status,
    "UNKNOWN",
  );

  // Control C: Layers and paths editable, all text converted to outlines -> withheld & flags contradiction!
  const outlinesCell = runMultiClause(
    afReq,
    afClauses,
    "Open .afdesign files with editable vector paths and layers, all text converted to outlines.",
  );
  assert.equal(outlinesCell.status, "UNKNOWN");
  assert.match(outlinesCell.uncertainty ?? "", /Contradictory quote for: Editable text/i);

  // Control D & E: Vector layers only reused for undo/redo -> UNKNOWN; explicit non-destructive undo/redo -> MET
  const undoClauses = [
    { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability" as const },
    { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability" as const },
  ];
  assert.equal(
    runMultiClause(req, undoClauses, "Full vector path and layer editing tools.").status,
    "UNKNOWN",
  );
  assert.equal(
    runMultiClause(req, undoClauses, "Full vector path and layer editing with non-destructive undo/redo.").status,
    "MET",
  );

  // Control G (Unrelated domain generalization): manuscript folders cited for organization + restoring deleted chapters -> UNKNOWN!
  const manuscriptReq = buildMatrixRequirementRefs([
    { title: "Organize manuscript into folders and restore deleted chapters", priority: "MUST_HAVE" },
  ]);
  const manuscriptClauses = [
    { clauseId: "REQ-1.C1", clause: "Organize manuscript into folders", kind: "capability" as const },
    { clauseId: "REQ-1.C2", clause: "Restore deleted chapters", kind: "capability" as const },
  ];
  assert.equal(
    runMultiClause(manuscriptReq, manuscriptClauses, "Organize your manuscript into nested folders.").status,
    "UNKNOWN",
  );
  assert.equal(
    quoteSupportsCapabilityClause(
      "Organize your manuscript into nested folders.",
      "Restore deleted chapters",
      manuscriptReq[0].title,
      ["Organize manuscript into folders"],
    ).supported,
    false,
  );
  assert.equal(
    runMultiClause(
      manuscriptReq,
      manuscriptClauses,
      "Organize your manuscript into nested folders and restore deleted chapters from archive.",
    ).status,
    "MET",
  );

  // 3. P1 Follow-up query word-boundary trimming, exclusion inclusion, repeated-URL passage merging & diagnostics
  const longReqs = buildMatrixRequirementRefs([
    { title: "Import Affinity Designer (.afdesign) documents preserving editable vector paths and layers", priority: "MUST_HAVE" },
    { title: "Vector path and layer editing with non-destructive undo/redo", priority: "MUST_HAVE" },
    { title: "No generative AI features anywhere in the application", priority: "MUST_HAVE" },
  ]);
  const cleanFollowUp = buildExaCandidateFollowUpQuery(
    { name: "Linearity Curve", url: linearityStore },
    {
      title: "iPad Vector Illustration",
      description: "iPadOS app",
      deliverable: "App",
      tags: ["vector"],
      requirements: longReqs,
    },
  );
  // Includes the strict AI exclusion even though it's REQ-3, and never cuts mid-word!
  assert.match(cleanFollowUp, /No generative AI/i);
  assert.doesNotMatch(cleanFollowUp, /\bpreser\b|\bdocum\b|\bapplica\b/);

  // Repeated URL in follow-up appends genuinely new passages instead of dropping them, and logs diagnostics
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
        // Follow-up returns the SAME URL with a brand-new passage proving non-destructive undo/redo!
        return Response.json({
          results: [{ title: "TestApp", url: repeatedUrl, highlights: ["Includes non-destructive undo/redo across all edits."] }],
        });
      }
      llmTurn++;
      const payload =
        llmTurn === 1
          ? JSON.stringify({
              requirements: [
                {
                  requirementKey: "REQ-1",
                  clauses: [
                    { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability", excludedSubject: null, numericBound: null },
                    { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability", excludedSubject: null, numericBound: null },
                  ],
                },
              ],
            })
          : llmTurn === 2
            ? JSON.stringify({
                schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                candidates: [{ name: "TestApp", url: repeatedUrl, urlKind: "official_vendor", summary: "Vector editor" }],
              })
            : JSON.stringify({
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
    // Repeated URL passage merge enabled Pass 2 to prove BOTH clauses -> MET!
    assert.equal(mergedResult.candidates[0].assessments[0].status, "MET");
    const diagEvent = loggedEvents.find((e) => e.event === "ai.discovery.diagnostics");
    assert.ok(diagEvent, "Expected ai.discovery.diagnostics event");
    assert.equal(diagEvent.appendedPassages, 1);
    assert.equal(diagEvent.followUpSucceeded, 1);
    // Never logs private draft text!
    assert.doesNotMatch(JSON.stringify(diagEvent), /Secret Draft Title|Private draft details/);
  } finally {
    console.info = origInfo;
  }

  // 4. P2 Reimport preserves hands-on notes as unverified history + Copy Summary includes caveats + updated banner copy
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
        evidence: "Editable paths and layers confirmed in docs.",
        handsOnNotes: "Opened sample V1 file on iPad Air; sublayers edited cleanly.",
        sourceUrl: graphicUrl,
        uncertainty: "Live text fidelity still needs confirmation.",
      },
    ],
  };
  const rankedVerified = rankAlternativeCandidates([verifiedCandidate], req);
  const summaryWithCaveat = formatMatrixSummaryText({ title: "iPad App", requirements: req, ranked: rankedVerified });
  assert.match(summaryWithCaveat, /Opened sample V1 file on iPad Air/);
  assert.match(summaryWithCaveat, /Caveat: Live text fidelity still needs confirmation\./);

  const exportedJson = buildMatrixExportJson({ title: "iPad App", requirements: req, ranked: rankedVerified });
  const reimportedWithNotes = parseAlternativesImportJson(JSON.stringify(exportedJson), req);
  assert.equal(reimportedWithNotes.ok, true);
  if (reimportedWithNotes.ok) {
    const cell = reimportedWithNotes.candidates[0].assessments[0];
    // Never trusts imported verification automatically
    assert.equal(cell.source, "DOCUMENTED");
    assert.equal(cell.handsOnNotes, null);
    // Preserves imported note in previousObservation and warns user!
    assert.equal(cell.previousObservation?.handsOnNotes, "Opened sample V1 file on iPad Air; sublayers edited cleanly.");
    assert.ok(reimportedWithNotes.warnings.some((w) => /unverified history/i.test(w)));
    const reranked = rankAlternativeCandidates(reimportedWithNotes.candidates, req);
    assert.equal(reranked[0].verifiedMustMet, 0);
  }

  const matrixSource = readFileSync(
    path.join(process.cwd(), "src/components/ExistingSolutionsMatrix.tsx"),
    "utf8",
  );
  assert.match(matrixSource, /0 fully supported/);
  assert.doesNotMatch(matrixSource, /has evidence for 0\//);
  assert.match(matrixSource, /Unverified imported hands-on history/);

  // 5. Adversarial red-team controls (pre-Round 8 hardening):
  // - Competitor domain mentioned in a store listing ("Import from https://figma.com") MUST NOT link to figma.com!
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityStore,
      "https://www.figma.com/pricing",
      "Figma pricing and Linearity Curve comparison.",
      "Linearity Curve on the App Store. Import from https://www.figma.com and switch from figma.com!",
    ),
    false,
  );
  // - Reciprocal vendor link back to exact immutable store listing ID IS trusted even when store highlight omits footer link!
  assert.equal(
    isTrustedCandidateSourceUrl(
      "Linearity Curve",
      linearityStore,
      "https://www.linearity.io/comparison/affinity-designer/",
      `Linearity Curve vs Affinity Designer. Download on App Store: ${linearityStore}`,
      "Linearity Curve on the App Store. Vector design on iPad.",
    ),
    true,
  );
  // - Positive "no limit on ..." phrasing MUST NOT be misflagged as a contradiction!
  assert.equal(
    quoteSupportsCapabilityClause(
      "No limit on vector layers or undo steps.",
      "Editable vector layers",
      "Vector layer editing",
    ).supported,
    true,
  );
  // - Unshipped / roadmap promises ("coming soon") MUST NOT prove a capability!
  assert.equal(
    quoteSupportsCapabilityClause(
      "Non-destructive undo/redo is coming soon and on our roadmap.",
      "Non-destructive undo/redo",
      "Vector editing with non-destructive undo/redo",
    ).supported,
    false,
  );
  // - Unrelated-format denial ("Cannot import PSD files") MUST NOT turn .afdesign import into UNMET!
  assert.equal(
    quoteContradictsClause(
      "Cannot import PSD files.",
      "Import .afdesign files",
      "Import .afdesign files with editable layers",
      "capability",
      "",
      null,
    ),
    false,
  );
  // - Untrusted cell.evidence MUST NOT survive on PARTIAL when cell.sourceUrl points to another product!
  const partialLeak = validateAudit(
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Linearity Curve",
          url: linearityStore,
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
                { clauseId: "REQ-1.C1", clause: "Vector path and layer editing", kind: "capability", verdict: "PROVEN", verbatimQuote: "Vector design on iPad with paths and layers", sourceUrl: linearityStore },
                { clauseId: "REQ-1.C2", clause: "Non-destructive undo/redo", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, sourceUrl: null },
              ],
            },
          ],
        },
      ],
    }),
    [wrongProductDraft],
    req,
    [
      { title: "Linearity Curve", url: linearityStore, snippet: "Vector design on iPad with paths and layers." },
      { title: "Graphic for iPad", url: graphicUrl, snippet: "Graphic for iPad supports vector layers." },
    ],
    [{ requirementKey: "REQ-1", clauses: undoClauses }],
  )[0].assessments[0];
  assert.equal(partialLeak.status, "PARTIAL");
  assert.equal(partialLeak.sourceUrl, linearityStore);
  assert.doesNotMatch(partialLeak.evidence ?? "", /Graphic for iPad/i);

  // - Follow-up query preserves trailing "pricing comparison privacy" even with long names/requirements!
  const maxLenQuery = buildExaCandidateFollowUpQuery(
    { name: "Super Long Professional Vector Illustration Studio Deluxe Pro", url: linearityStore },
    {
      title: "iPad Vector Illustration",
      description: "iPadOS app",
      deliverable: "App",
      tags: ["vector"],
      requirements: buildMatrixRequirementRefs([
        { title: "Import Affinity Designer (.afdesign .svg .pdf .png) documents preserving editable vector paths and layers", priority: "MUST_HAVE" },
        { title: "Strictly no generative AI tools or mandatory cloud telemetry accounts anywhere", priority: "MUST_HAVE" },
      ]),
    },
  );
  assert.ok(maxLenQuery.length <= 220);
  assert.match(maxLenQuery, /pricing comparison privacy$/);
});
