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
  buildExaQueriesFromSpec,
  createDiscoveryProviderAdapter,
  enforceRetrievedSourceUrls,
  quoteAppearsInPassage,
  validateAudit,
} from "../src/lib/ai/discovery-providers.ts";
import {
  ALTERNATIVES_SCHEMA_VERSION,
  buildMatrixRequirementRefs,
  evaluateCandidateBudgetFit,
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
  let llmCallIndex = 0;

  // Pass 1 overclaims MET on REQ-2 (subjective speed) + REQ-3 (silence) + fabricates a URL
  const pass1Json = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "CiteVault",
        url: "https://citevault.example",
        pricing: "Pro $59/year",
        plan: { amount: 59, currency: "USD", cadence: "year", tierName: "Pro", isCompleteTotal: true },
        summary: "Desktop citation library manager.",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Docs confirm native offline read/write for .bib and .ris files.",
            sourceUrl: "https://citevault.example/docs/formats",
            uncertainty: null,
          },
          {
            requirementKey: "REQ-2",
            status: "MET",
            evidence: "Uses Rust indexing for fast search.",
            sourceUrl: "https://citevault.example/docs/formats",
            uncertainty: null,
          },
          {
            requirementKey: "REQ-3",
            status: "MET",
            evidence: "Runs locally offline.",
            sourceUrl: "https://hallucinated-domain.example/privacy",
            uncertainty: null,
          },
        ],
      },
    ],
  });

  // Pass 2 adversarial verifier supplies verbatim clause quotes, downgrades REQ-2 & REQ-3 to UNKNOWN, and flags uncertain tier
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
                clause: "Strictly zero telemetry",
                kind: "negative_exclusion",
                verdict: "UNPROVEN",
                verbatimQuote: null,
                sourceUrl: null,
              },
              {
                clause: "No generative AI",
                kind: "negative_exclusion",
                verdict: "UNPROVEN",
                verbatimQuote: null,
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
    llmCallIndex += 1;
    const payload = llmCallIndex === 1 ? pass1Json : pass2Json;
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
  assert.equal(exaCalls.length, 2);
  assert.equal(llmCallIndex, 2);
  assert.match(llmSystemPrompts[1], /strict adversarial auditor/i);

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
          clause: "Offline read and write",
          kind: "capability",
          verdict: "PROVEN",
          verbatimQuote: "Offline read and write, $15/year",
          sourceUrl: url,
        },
      ],
    },
  ] };
  const draft = JSON.stringify({ schemaVersion: ALTERNATIVES_SCHEMA_VERSION, candidates: [candidate] });
  for (const mode of ["success", "no-pages", "bad-json", "timeout", "missing", "renamed", "invented"]) {
    let searches = 0, calls = 0, reserved = 0, released = 0;
    const adapter = createDiscoveryProviderAdapter(async (endpoint, init) => {
      if (String(endpoint).includes("api.exa.ai")) {
        searches++;
        assert.equal(new Headers(init?.headers).get("x-api-key"), "search");
        return Response.json({ results: mode === "no-pages" ? [] : [{ title: "Library", url, highlights: ["Offline read and write, $15/year"] }] });
      }
      calls++;
      let content = draft;
      if (calls === 2) {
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
    assert.deepEqual([searches, calls, reserved, released, result.ok], [2, mode === "no-pages" ? 0 : 2, 1, success ? 0 : 1, success], mode);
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
    const payload = seenModels.length === 1
      ? JSON.stringify({
          schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
          candidates: [{ ...drafts[0], url: officialUrl }],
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
  assert.deepEqual(seenModels, ["gpt-4o-mini", "gpt-5-mini"]);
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
