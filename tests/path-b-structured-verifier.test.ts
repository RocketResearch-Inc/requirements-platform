import assert from "node:assert/strict";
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

  // Pass 2 adversarial verifier downgrades REQ-2 & REQ-3 to UNKNOWN and flags uncertain free-vs-pro tier
  const pass2Json = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "CiteVault",
        url: "https://citevault.example",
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
          },
          {
            requirementKey: "REQ-2",
            status: "UNKNOWN",
            evidence: "Rust indexing is mentioned, but no sub-50ms 100k benchmark is published.",
            sourceUrl: "https://citevault.example/docs/formats",
            uncertainty: "Benchmark search latency on a real 100k-entry library.",
          },
          {
            requirementKey: "REQ-3",
            status: "UNKNOWN",
            evidence: "Local offline storage is documented, but no zero-telemetry or zero-AI policy appears in retrieved passages.",
            sourceUrl: "https://hallucinated-domain.example/privacy",
            uncertainty: "Check vendor privacy policy and settings for telemetry and AI tools.",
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
  const candidate = { name: "Library", url, plan, planSourceUrl: url, assessments: [
    { requirementKey: "REQ-1", status: "MET", sourceUrl: url, evidence: "Offline read and write" }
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
