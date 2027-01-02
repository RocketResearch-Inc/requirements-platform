import assert from "node:assert/strict";
import test from "node:test";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { loadAiDiscoveryConfig } from "../src/lib/ai/discovery-config.ts";
import {
  buildExaCandidateFollowUpQuery,
  buildExaQueriesFromSpec,
  buildSearchQueryFromSpec,
  createDiscoveryProviderAdapter,
  extractFileExtensionTokens,
  parseRequirementDecomposition,
  quoteExcludesSubject,
  quoteMatchesNumericBound,
  validateAudit,
} from "../src/lib/ai/discovery-providers.ts";
import { discoverExternalAlternativeSolutions } from "../src/lib/ai/discovery-service.ts";
import {
  createAiProviderAdapter,
  extractJsonObjectFromText,
  normalizeExpandedSpecOutput,
} from "../src/lib/ai/providers.ts";
import { expandProjectSpecDraft } from "../src/lib/ai/service.ts";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import { ALTERNATIVES_SCHEMA_VERSION, buildMatrixRequirementRefs } from "../src/lib/existing-solutions.ts";

const PRO_USER: EntitlementUser = {
  id: "user_orth_pro",
  email: "architect@example.org",
  emailVerified: new Date("2026-12-01T00:00:00Z"),
  username: "architect",
  role: "USER",
  accountTier: "PRO",
  hasActiveProSubscription: true,
  hasActiveOfficialSubscription: false,
};

test("Orthogonal Domain 1 (Local-first PKM / Writing): numeric unit normalization, exclusion polarity, and blind entailment decisions", () => {
  const reqs = buildMatrixRequirementRefs([
    { title: "Index and search local .md and .bib notes in under 50 ms", priority: "MUST_HAVE" },
    { title: "Zero cloud telemetry or usage analytics", priority: "MUST_HAVE" },
  ]);

  const decomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            {
              clauseId: "REQ-1.C1",
              clause: "Search local .md and .bib notes under 50 ms",
              kind: "measured_benchmark",
              excludedSubject: null,
              unitFamily: "time",
              numericBound: { operator: "<", value: 50, unit: "ms" },
            },
          ],
        },
        {
          requirementKey: "REQ-2",
          clauses: [
            {
              clauseId: "REQ-2.C1",
              clause: "Zero cloud telemetry",
              kind: "negative_exclusion",
              excludedSubject: "cloud telemetry",
              unitFamily: null,
              numericBound: null,
            },
          ],
        },
      ],
    },
    reqs,
  );

  // Unit normalization: 0.04 s (40 ms) satisfies < 50 ms; 80 ms violates < 50 ms
  assert.equal(quoteMatchesNumericBound("Full-text search completes in 0.04 s on 10k notes.", decomp[0].clauses[0].numericBound!), true);
  assert.equal(quoteMatchesNumericBound("Full-text search completes in 80 ms on 10k notes.", decomp[0].clauses[0].numericBound!), false);

  // Local exclusion polarity: unrelated negation fails; direct exclusion passes
  assert.equal(quoteExcludesSubject("We show no ads, but cloud telemetry is required for sync.", "cloud telemetry"), false);
  assert.equal(quoteExcludesSubject("NoteVault collects zero cloud telemetry by default.", "cloud telemetry"), true);

  const url = "https://notevault.example/docs";
  const snippets = [
    {
      title: "NoteVault Docs",
      url,
      snippet:
        "NoteVault indexes local .md and .bib vaults. Full-text search completes in 0.04 s on 10k notes. NoteVault collects zero cloud telemetry by default.",
    },
  ];
  const drafts = [
    {
      id: "c1",
      name: "NoteVault",
      kind: "EXISTING_PRODUCT" as const,
      url,
      urlKind: "official_vendor",
      pricing: "Free",
      summary: "Local markdown vault.",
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
  const auditJson = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "NoteVault",
        url,
        urlKind: "official_vendor",
        pricing: "Free",
        planSourceUrl: url,
        plan: { amount: 0, currency: null, cadence: "free", tierName: null, isCompleteTotal: true },
        summary: "Local markdown vault.",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Measured 0.04 s search.",
            sourceUrl: url,
            uncertainty: null,
            clauses: [
              {
                clauseId: "REQ-1.C1",
                clause: "Search local .md and .bib notes under 50 ms",
                kind: "measured_benchmark",
                verdict: "PROVEN",
                verbatimQuote: "Full-text search completes in 0.04 s on 10k notes",
                excludedSubject: null,
                sourceUrl: url,
              },
            ],
          },
          {
            requirementKey: "REQ-2",
            status: "MET",
            evidence: "Zero cloud telemetry.",
            sourceUrl: url,
            uncertainty: null,
            clauses: [
              {
                clauseId: "REQ-2.C1",
                clause: "Zero cloud telemetry",
                kind: "negative_exclusion",
                verdict: "PROVEN",
                verbatimQuote: "NoteVault collects zero cloud telemetry by default",
                excludedSubject: "cloud telemetry",
                sourceUrl: url,
              },
            ],
          },
        ],
      },
    ],
  });

  // Pass 2b rejects REQ-2 (e.g. "by default" allows opt-in telemetry) -> REQ-2 downgrades to UNKNOWN while REQ-1 stays MET
  const decisions = new Map([
    ["C0:REQ-1:REQ-1.C1", { decision: "ACCEPT" as const, reason: "Directly measures 0.04 s (< 50 ms)." }],
    ["C0:REQ-2:REQ-2.C1", { decision: "REJECT" as const, reason: "By-default wording does not guarantee strict zero telemetry." }],
  ]);
  const audited = validateAudit(auditJson, drafts, reqs, snippets, decomp, undefined, { decisions });
  assert.equal(audited[0].assessments[0].status, "MET");
  assert.equal(audited[0].assessments[1].status, "UNKNOWN");
  assert.match(audited[0].assessments[1].uncertainty ?? "", /By-default wording/);
});

test("Orthogonal Domain 2 (Audio / Podcast DAW): no hardcoded 'import' query bias and markdown-fenced Pass 2 JSON succeeds", () => {
  const reqs = buildMatrixRequirementRefs([
    { title: "Record multitrack .wav and .flac audio with monitoring latency under 10 ms", priority: "MUST_HAVE" },
    { title: "No generative AI voice features", priority: "MUST_HAVE" },
  ]);
  const input = {
    title: "Linux Multitrack Podcast Recorder",
    description: "- **Platform / device & input:** Linux desktop with USB audio interface",
    deliverable: "Native desktop DAW",
    tags: ["audio", "linux"],
    requirements: reqs,
  };
  const followUp = buildExaCandidateFollowUpQuery({ name: "Ardour" }, input);
  assert.doesNotMatch(followUp, /\bimport\b/i);
  assert.match(followUp, /\.wav/);
  assert.match(followUp, /\.flac/);
  assert.match(followUp, /No generative AI/i);
  assert.match(followUp, /documentation pricing comparison privacy$/);

  // Markdown-fenced Pass 2 JSON (common on Anthropic/OpenAI-compatible providers) must NOT throw SyntaxError
  const url = "https://ardour.example/features";
  const snippets = [{ title: "Ardour Features", url, snippet: "Ardour records .wav and .flac with 6 ms monitoring latency." }];
  const drafts = [
    {
      id: "a1",
      name: "Ardour",
      kind: "EXISTING_PRODUCT" as const,
      url,
      urlKind: "official_vendor",
      pricing: "$1 one-time",
      summary: "Open-source DAW.",
      assessments: reqs.slice(0, 1).map((r) => ({
        requirementKey: r.key,
        status: "UNKNOWN" as const,
        source: "DOCUMENTED" as const,
        evidence: null,
        sourceUrl: null,
        uncertainty: null,
      })),
    },
  ];
  const fencedPass2 = [
    "Here is the strict audit:",
    "```json",
    JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Ardour",
          url,
          urlKind: "official_vendor",
          pricing: "$1 one-time",
          planSourceUrl: url,
          plan: { amount: 1, currency: "USD", cadence: "one-time", tierName: null, isCompleteTotal: true },
          summary: "Open-source DAW.",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "MET",
              evidence: "Records .wav and .flac at 6 ms.",
              sourceUrl: url,
              uncertainty: null,
              clauses: [
                {
                  clauseId: "REQ-1.C1",
                  clause: "Record .wav and .flac under 10 ms",
                  kind: "measured_benchmark",
                  verdict: "PROVEN",
                  verbatimQuote: "Ardour records .wav and .flac with 6 ms monitoring latency",
                  excludedSubject: null,
                  sourceUrl: url,
                },
              ],
            },
          ],
        },
      ],
    }),
    "```",
  ].join("\n");

  const audited = validateAudit(fencedPass2, drafts, reqs.slice(0, 1), snippets);
  assert.equal(audited[0].assessments[0].status, "MET");
});

test("Orthogonal Domain 3 (Mechanical CAD / Hardware): multi-page official proof passes while directory and fabricated quotes fail closed", () => {
  const reqs = buildMatrixRequirementRefs([
    { title: "Export parametric .step and .stl assemblies cleanly without cloud lock-in", priority: "MUST_HAVE" },
  ]);
  const formatsUrl = "https://soliddraft.example/docs/formats";
  const offlineUrl = "https://soliddraft.example/docs/offline";
  const directoryUrl = "https://alternativeto.net/software/soliddraft/";
  const snippets = [
    { title: "Formats", url: formatsUrl, snippet: "SolidDraft exports parametric .step and .stl assemblies with full tolerance." },
    { title: "Offline", url: offlineUrl, snippet: "SolidDraft stores every assembly locally on disk with zero cloud lock-in." },
    { title: "Directory", url: directoryUrl, snippet: "SolidDraft is a great free CAD tool for everyone." },
  ];
  const drafts = [
    {
      id: "cad1",
      name: "SolidDraft",
      kind: "EXISTING_PRODUCT" as const,
      url: formatsUrl,
      urlKind: "official_vendor",
      pricing: "Free",
      summary: "Parametric CAD.",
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
  const decomp = parseRequirementDecomposition(
    {
      requirements: [
        {
          requirementKey: "REQ-1",
          clauses: [
            { clauseId: "REQ-1.C1", clause: "Export .step and .stl", kind: "capability", excludedSubject: null, unitFamily: null, numericBound: null },
            { clauseId: "REQ-1.C2", clause: "No cloud lock-in", kind: "negative_exclusion", excludedSubject: "cloud lock-in", unitFamily: null, numericBound: null },
          ],
        },
      ],
    },
    reqs,
  );

  // Multi-page official quotes across formatsUrl + offlineUrl pass
  const multiPageRaw = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "SolidDraft",
        url: formatsUrl,
        urlKind: "official_vendor",
        pricing: "Free",
        planSourceUrl: formatsUrl,
        plan: { amount: 0, currency: null, cadence: "free", tierName: null, isCompleteTotal: true },
        summary: "Parametric CAD.",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            evidence: "Verified across format and offline docs.",
            sourceUrl: formatsUrl,
            uncertainty: null,
            clauses: [
              {
                clauseId: "REQ-1.C1",
                clause: "Export .step and .stl",
                kind: "capability",
                verdict: "PROVEN",
                verbatimQuote: "SolidDraft exports parametric .step and .stl assemblies",
                excludedSubject: null,
                sourceUrl: formatsUrl,
              },
              {
                clauseId: "REQ-1.C2",
                clause: "No cloud lock-in",
                kind: "negative_exclusion",
                verdict: "PROVEN",
                verbatimQuote: "stores every assembly locally on disk with zero cloud lock-in",
                excludedSubject: "cloud lock-in",
                sourceUrl: offlineUrl,
              },
            ],
          },
        ],
      },
    ],
  });
  const ok = validateAudit(multiPageRaw, drafts, reqs, snippets, decomp);
  assert.equal(ok[0].assessments[0].status, "MET");
  assert.equal(ok[0].assessments[0].clauseEvidence?.length, 2);
  assert.equal(ok[0].assessments[0].clauseEvidence?.[1].sourceUrl, offlineUrl);

  // Fabricated quote or directory citation fails closed to UNKNOWN
  const fabricatedRaw = multiPageRaw.replace(
    "SolidDraft exports parametric .step and .stl assemblies",
    "SolidDraft exports every CAD file in existence",
  );
  const failedFabricated = validateAudit(fabricatedRaw, drafts, reqs, snippets, decomp);
  assert.equal(failedFabricated[0].assessments[0].status, "UNKNOWN");

  const dirCitedRaw = multiPageRaw.replace(offlineUrl, directoryUrl);
  const failedDir = validateAudit(dirCitedRaw, drafts, reqs, snippets, decomp);
  assert.equal(failedDir[0].assessments[0].status, "UNKNOWN");
});

test("Orthogonal Domain 4 (DevOps / Security CLI): ignores domains/versions/abbreviations as file extensions and sets max_tokens on OpenAI-compatible verifier", async () => {
  const dirtyText =
    "Runs on Node.js 22.14 (e.g., against https://github.com/org/repo and api.getreqs.io) and emits *.sarif and .json reports";
  assert.deepEqual(extractFileExtensionTokens(dirtyText, 4), [".sarif", ".json"]);

  const reqs = buildMatrixRequirementRefs([
    { title: "Scan Node.js 22.14 repos from github.com and export .sarif and .json reports", priority: "MUST_HAVE" },
    { title: "Startup latency under 250 ms with zero external code upload", priority: "MUST_HAVE" },
  ]);
  const input = {
    title: "Offline CI Security Scanner",
    description: "CLI for https://example.com teams using Node.js 22.14 (e.g., pre-commit hooks).",
    deliverable: "Single CLI binary",
    tags: ["cli", "security"],
    requirements: reqs,
  };
  const q1 = buildSearchQueryFromSpec(input);
  const [, q2] = buildExaQueriesFromSpec(input);
  const follow = buildExaCandidateFollowUpQuery({ name: "ScanCLI" }, input);
  assert.doesNotMatch(q1, /(?:^|\s)\.(?:com|io|14|js|g)\b/i);
  assert.match(q1, /\.sarif/);
  assert.match(q1, /\.json/);
  assert.doesNotMatch(q2, /(?:^|\s)\.(?:com|io|14|js|g)\b/i);
  assert.match(q2, /\.sarif/);
  assert.doesNotMatch(follow, /(?:^|\s)\.(?:com|io|14|js|g)\b/i);
  assert.match(follow, /\.sarif/);
  assert.match(follow, /\.json/);

  // Verify OpenAI-compatible provider sends explicit max_tokens on Pass 0, Pass 1, and Pass 2!
  const llmBodies: Array<Record<string, unknown>> = [];
  const docUrl = "https://scancli.example/docs";
  let llmCall = 0;
  const adapter = createDiscoveryProviderAdapter(async (endpoint, init) => {
    const url = String(endpoint);
    if (url.includes("api.tavily.com")) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "ScanCLI Docs",
              url: docUrl,
              content: "ScanCLI exports .sarif and .json reports. Cold startup takes 90 ms with zero external code upload.",
            },
          ],
        }),
        { status: 200 },
      );
    }
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    llmBodies.push(body);
    llmCall += 1;
    if (llmCall === 1) {
      // Pass 0 decomposition
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                requirements: [
                  {
                    requirementKey: "REQ-1",
                    clauses: [{ clauseId: "REQ-1.C1", clause: "Export .sarif and .json", kind: "capability", excludedSubject: null, unitFamily: null, numericBound: null }],
                  },
                  {
                    requirementKey: "REQ-2",
                    clauses: [
                      { clauseId: "REQ-2.C1", clause: "Startup under 250 ms", kind: "measured_benchmark", excludedSubject: null, unitFamily: "time", numericBound: { operator: "<", value: 250, unit: "ms" } },
                      { clauseId: "REQ-2.C2", clause: "Zero external code upload", kind: "negative_exclusion", excludedSubject: "external code upload", unitFamily: null, numericBound: null },
                    ],
                  },
                ],
              }),
            },
          }],
        }),
        { status: 200 },
      );
    }
    if (llmCall === 2) {
      // Pass 1 extraction
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                candidates: [{ name: "ScanCLI", url: docUrl, urlKind: "official_vendor", pricing: "Free", planSourceUrl: docUrl, plan: { amount: 0, currency: null, cadence: "free", tierName: null, isCompleteTotal: true }, summary: "CLI scanner." }],
              }),
            },
          }],
        }),
        { status: 200 },
      );
    }
    if (llmCall === 3) {
      // Pass 2 verification (wrapped in prose + markdown fence to test cross-provider resilience)
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: "Audit {summary}:\n```json\n" + JSON.stringify({
                schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
                candidates: [{
                  name: "ScanCLI",
                  url: docUrl,
                  urlKind: "official_vendor",
                  pricing: "Free",
                  planSourceUrl: docUrl,
                  plan: { amount: 0, currency: null, cadence: "free", tierName: null, isCompleteTotal: true },
                  summary: "CLI scanner.",
                  assessments: [
                    {
                      requirementKey: "REQ-1",
                      status: "MET",
                      evidence: "Exports .sarif and .json.",
                      sourceUrl: docUrl,
                      uncertainty: null,
                      clauses: [{ clauseId: "REQ-1.C1", clause: "Export .sarif and .json", kind: "capability", verdict: "PROVEN", verbatimQuote: "ScanCLI exports .sarif and .json reports", excludedSubject: null, sourceUrl: docUrl }],
                    },
                    {
                      requirementKey: "REQ-2",
                      status: "MET",
                      evidence: "90 ms cold startup, zero upload.",
                      sourceUrl: docUrl,
                      uncertainty: null,
                      clauses: [
                        { clauseId: "REQ-2.C1", clause: "Startup under 250 ms", kind: "measured_benchmark", verdict: "PROVEN", verbatimQuote: "Cold startup takes 90 ms with zero external code upload", excludedSubject: null, sourceUrl: docUrl },
                        { clauseId: "REQ-2.C2", clause: "Zero external code upload", kind: "negative_exclusion", verdict: "PROVEN", verbatimQuote: "Cold startup takes 90 ms with zero external code upload", excludedSubject: "external code upload", sourceUrl: docUrl },
                      ],
                    },
                  ],
                }],
              }) + "\n```",
            },
          }],
        }),
        { status: 200 },
      );
    }
    // Pass 2b blind entailment judge
    const userPayload = JSON.parse(String((body.messages as Array<{ content: string }>)[1].content)) as {
      claims: Array<{ claimId: string }>;
    };
    return new Response(
      JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              decisions: userPayload.claims.map((c) => ({ claimId: c.claimId, decision: "ACCEPT", reason: "Directly entails clause." })),
            }),
          },
        }],
      }),
      { status: 200 },
    );
  });

  const env = {
    NODE_ENV: "production",
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_SPEC_PROVIDER: "openai-compatible",
    AI_SPEC_BASE_URL: "https://gateway.example/v1",
    AI_SPEC_API_KEY: "test-key",
    AI_SPEC_MODEL: "test-model",
    AI_DISCOVERY_ENABLED: "true",
    AI_DISCOVERY_PROVIDER: "tavily",
    TAVILY_API_KEY: "tvly-test",
    AI_DISCOVERY_VERIFY_CLAIMS: "true",
  };
  const aiConfig = loadAiAssistConfig(env);
  const discoveryConfig = loadAiDiscoveryConfig(env, { aiConfig });
  const res = await adapter.discoverExternalSolutions(input, discoveryConfig, aiConfig);
  assert.equal(res.candidates.length, 1);
  assert.equal(res.candidates[0].assessments[0].status, "MET");
  assert.equal(res.candidates[0].assessments[1].status, "MET");
  assert.equal(llmBodies.length, 4);
  assert.equal(llmBodies[0].max_tokens, 2048); // Pass 0
  assert.equal(llmBodies[1].max_tokens, 2048); // Pass 1
  assert.equal(llmBodies[2].max_tokens, 8192); // Pass 2 verifier
  assert.ok(typeof llmBodies[3].max_tokens === "number" && (llmBodies[3].max_tokens as number) >= 2048); // Pass 2b
});

test("Orthogonal Domain 5 (Privacy-First Mobile Finance) & Spec-Builder Boundaries: stray braces, priority normalization, partial-coverage trap, and exact credit refunds on provider 5xx/malformed JSON", async () => {
  // 1. Prose with stray braces before/after valid JSON extracts cleanly
  const proseWithBraces =
    'Drafting spec for {offline mobile budgeter}:\n{"title":"PocketLedger","description":"## Overview\\nOffline personal ledger for .csv and .ofx statements.","deliverable":"iOS and Android app","tags":["finance","offline"],"requirements":[{"title":"Import bank .csv and .ofx exports locally","priority":"MUST-HAVE"},{"title":"Optional encrypted backup","priority":"NICE TO HAVE"}]}\nNote: customize {tags} later.';
  const extracted = extractJsonObjectFromText(proseWithBraces);
  const normalized = normalizeExpandedSpecOutput(extracted, { prompt: "offline mobile finance app" });
  assert.equal(normalized.title, "PocketLedger");
  assert.equal(normalized.requirements[0].priority, "MUST_HAVE");
  assert.equal(normalized.requirements[1].priority, "NICE_TO_HAVE");

  // Unknown priority still fails closed!
  assert.throws(
    () =>
      normalizeExpandedSpecOutput(
        {
          title: "PocketLedger",
          description: "## Overview\nOffline mobile finance tracker.",
          deliverable: "Mobile app",
          tags: ["finance"],
          requirements: [{ title: "Track monthly expenses offline", priority: "LOW" }],
        },
        { prompt: "offline finance" },
      ),
    /Unknown priority/,
  );

  // 2. Spec-builder boundary checks & credit refund on provider 5xx / malformed JSON
  const config = loadConfig({ PLATFORM_MODE: "hosted" });
  const aiConfig = loadAiAssistConfig({
    NODE_ENV: "production",
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_SPEC_PROVIDER: "gemini",
    GEMINI_API_KEY: "gem-test",
  });

  // Minimal < 6 char input rejected 400 before consuming quota
  let quotaCalls = 0;
  const tooShort = await expandProjectSpecDraft({
    user: PRO_USER,
    rawBody: { visibility: "PUBLIC", prompt: "hi" },
    config,
    aiConfig,
    consumeQuota: async () => {
      quotaCalls += 1;
      return { ok: true, quota: { remaining: 11, limit: 12, windowDays: 30 } };
    },
  });
  assert.equal(tooShort.ok, false);
  if (!tooShort.ok) assert.equal(tooShort.statusCode, 400);
  assert.equal(quotaCalls, 0);

  // Oversized prompt (> 2500 chars) rejected 400
  const tooLong = await expandProjectSpecDraft({
    user: PRO_USER,
    rawBody: { visibility: "PUBLIC", prompt: "a".repeat(2501) },
    config,
    aiConfig,
  });
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) assert.equal(tooLong.statusCode, 400);

  // Private visibility rejected 403
  const priv = await expandProjectSpecDraft({
    user: PRO_USER,
    rawBody: { visibility: "PRIVATE", prompt: "Offline mobile finance app with .ofx import" },
    config,
    aiConfig,
  });
  assert.equal(priv.ok, false);
  if (!priv.ok) assert.equal(priv.statusCode, 403);

  // Provider 503 refunds spec-builder quota cleanly and confirms non-charge
  let specRefunded = 0;
  const failingSpecAdapter = createAiProviderAdapter(async () => new Response("Service Unavailable", { status: 503 }));
  const failedSpec = await expandProjectSpecDraft({
    user: PRO_USER,
    rawBody: { visibility: "PUBLIC", prompt: "Offline mobile finance ledger with .csv and .ofx import" },
    config,
    aiConfig,
    adapter: failingSpecAdapter,
    consumeQuota: async () => ({
      ok: true,
      quota: { remaining: 11, limit: 12, windowDays: 30 },
      release: async () => {
        specRefunded += 1;
      },
    }),
  });
  assert.equal(failedSpec.ok, false);
  if (!failedSpec.ok) {
    assert.equal(failedSpec.statusCode, 502);
    assert.match(failedSpec.error, /not charged/i);
  }
  assert.equal(specRefunded, 1);

  // 3. Discovery truncated/malformed JSON + provider 5xx refunds credit accurately (monthly or bonus)
  let discoveryRefunded = 0;
  const discEnv = {
    NODE_ENV: "production",
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_SPEC_PROVIDER: "gemini",
    GEMINI_API_KEY: "gem-test",
    AI_DISCOVERY_ENABLED: "true",
    AI_DISCOVERY_PROVIDER: "tavily",
    TAVILY_API_KEY: "tvly-test",
    AI_DISCOVERY_VERIFY_CLAIMS: "false",
  };
  const discAi = loadAiAssistConfig(discEnv);
  const discCfg = loadAiDiscoveryConfig(discEnv, { aiConfig: discAi });
  const truncatedAdapter = createDiscoveryProviderAdapter(async (endpoint) => {
    if (String(endpoint).includes("api.tavily.com")) {
      return new Response(
        JSON.stringify({ results: [{ title: "PocketLedger", url: "https://pocketledger.example/", content: "Offline finance app." }] }),
        { status: 200 },
      );
    }
    return new Response(
      JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"schemaVersion":"getreqs.alternatives.v1","candidates":[{"name":"Pocket' }] } }] }),
      { status: 200 },
    );
  });
  const discRes = await discoverExternalAlternativeSolutions({
    user: PRO_USER,
    rawBody: {
      visibility: "PUBLIC",
      title: "Offline Mobile Finance Ledger",
      description: "iOS and Android budget app supporting .csv and .ofx files with no cloud account.",
      requirements: [{ title: "Import .csv and .ofx bank statements offline", priority: "MUST_HAVE" }],
    },
    config,
    aiConfig: discAi,
    discoveryConfig: discCfg,
    adapter: truncatedAdapter,
    consumeQuota: async () => ({
      ok: true,
      quota: { remaining: 0, limit: 8, windowDays: 30 },
      release: async () => {
        discoveryRefunded += 1;
      },
    }),
  });
  assert.equal(discRes.ok, false);
  if (!discRes.ok) {
    assert.equal(discRes.statusCode, 502);
    assert.match(discRes.error, /credit was restored/i);
  }
  assert.equal(discoveryRefunded, 1);

  // 4. Partial-coverage trap: verifier rates PARTIAL with 1 proven & 1 unproven clause -> stays PARTIAL (never upgraded to MET)
  const finReqs = buildMatrixRequirementRefs([
    { title: "Import .csv and .ofx bank exports offline", priority: "MUST_HAVE" },
  ]);
  const finUrl = "https://pocketledger.example/features";
  const finSnippets = [{ title: "Features", url: finUrl, snippet: "PocketLedger imports .csv files completely offline." }];
  const finDrafts = [
    {
      id: "f1",
      name: "PocketLedger",
      kind: "EXISTING_PRODUCT" as const,
      url: finUrl,
      urlKind: "official_vendor",
      pricing: "$10 one-time",
      summary: "Offline finance.",
      assessments: finReqs.map((r) => ({
        requirementKey: r.key,
        status: "UNKNOWN" as const,
        source: "DOCUMENTED" as const,
        evidence: null,
        sourceUrl: null,
        uncertainty: null,
      })),
    },
  ];
  const finAudit = JSON.stringify({
    schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
    candidates: [
      {
        name: "PocketLedger",
        url: finUrl,
        urlKind: "official_vendor",
        pricing: "$10 one-time",
        planSourceUrl: finUrl,
        plan: { amount: 10, currency: "USD", cadence: "one-time", tierName: null, isCompleteTotal: true },
        summary: "Offline finance.",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "PARTIAL",
            evidence: "Supports .csv offline; .ofx unverified.",
            sourceUrl: finUrl,
            uncertainty: "OFX import not documented.",
            clauses: [
              { clauseId: "REQ-1.C1", clause: "Import .csv offline", kind: "capability", verdict: "PROVEN", verbatimQuote: "PocketLedger imports .csv files completely offline", excludedSubject: null, sourceUrl: finUrl },
              { clauseId: "REQ-1.C2", clause: "Import .ofx offline", kind: "capability", verdict: "UNPROVEN", verbatimQuote: null, excludedSubject: null, sourceUrl: null },
            ],
          },
        ],
      },
    ],
  });
  const finAudited = validateAudit(finAudit, finDrafts, finReqs, finSnippets);
  assert.equal(finAudited[0].assessments[0].status, "PARTIAL");
  assert.equal(finAudited[0].assessments[0].sourceUrl, finUrl);
});
