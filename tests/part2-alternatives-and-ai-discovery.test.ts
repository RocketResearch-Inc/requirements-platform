import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import {
  discoveryProcessorName,
  loadAiDiscoveryConfig,
} from "../src/lib/ai/discovery-config.ts";
import { createDiscoveryProviderAdapter } from "../src/lib/ai/discovery-providers.ts";
import {
  discoverExternalAlternativeSolutions,
  generateAdaptiveInterviewQuestions,
} from "../src/lib/ai/discovery-service.ts";
import { loadConfig } from "../src/lib/config.ts";
import { ALTERNATIVES_SCHEMA_VERSION } from "../src/lib/existing-solutions.ts";
import {
  createProjectAlternative,
  deleteProjectAlternative,
  listProjectAlternatives,
  updateProjectAlternative,
  type ProjectAlternativeRepo,
  type ProjectAlternativeRepoRow,
} from "../src/lib/project-alternatives-service.ts";

function makeInMemoryAltRepo(): ProjectAlternativeRepo {
  const rows: ProjectAlternativeRepoRow[] = [];
  return {
    listByProjectId: async (projectId) => rows.filter((r) => r.projectId === projectId),
    findById: async (id) => rows.find((r) => r.id === id) ?? null,
    countByProjectId: async (projectId) => rows.filter((r) => r.projectId === projectId).length,
    findByProjectAndName: async (projectId, nameNormalized) => {
      const match = rows.find(
        (r) => r.projectId === projectId && r.nameNormalized === nameNormalized,
      );
      return match ? { id: match.id } : null;
    },
    create: async (data) => {
      const row: ProjectAlternativeRepoRow = {
        id: `alt-${rows.length + 1}`,
        ...data,
        createdAt: new Date("2026-12-30T12:00:00.000Z"),
        updatedAt: new Date("2026-12-30T12:00:00.000Z"),
        author: { username: data.authorId, name: data.authorId },
      };
      rows.push(row);
      return row;
    },
    update: async (id, data) => {
      const idx = rows.findIndex((r) => r.id === id);
      const updated: ProjectAlternativeRepoRow = {
        ...rows[idx],
        ...data,
        updatedAt: new Date("2026-12-30T12:05:00.000Z"),
      };
      rows[idx] = updated;
      return updated;
    },
    delete: async (id) => {
      const idx = rows.findIndex((r) => r.id === id);
      if (idx >= 0) rows.splice(idx, 1);
    },
  };
}

describe("Persisted Project Alternatives service", () => {
  const config = loadConfig({ PLATFORM_MODE: "self-hosted", APP_URL: "https://getreqs.io" });
  const requester = {
    id: "req-1",
    role: "USER" as const,
    accountTier: "FREE" as const,
    hasActiveOfficialSubscription: false,
    hasActiveProSubscription: false,
    email: "req@example.com",
    emailVerified: new Date(),
  };
  const member = {
    id: "mem-2",
    role: "USER" as const,
    accountTier: "FREE" as const,
    hasActiveOfficialSubscription: false,
    hasActiveProSubscription: false,
    email: "mem@example.com",
    emailVerified: new Date(),
  };
  const publicProject = {
    id: "proj-1",
    slug: "vector-app",
    authorId: requester.id,
    title: "iPad Vector App",
    description: "Offline vector app",
    deliverable: "iPadOS app",
    tags: ["creative-tools"],
    visibility: "PUBLIC" as const,
    status: "OPEN" as const,
    voteCount: 3,
    requirements: [
      { order: 0, title: "Apple Pencil", details: null, priority: "MUST_HAVE" as const },
      { order: 1, title: "Affinity import", details: null, priority: "MUST_HAVE" as const },
    ],
    invites: [],
  };

  it("enforces private 404 isolation, duplicate prevention, and requester-only confirmation provenance", async () => {
    const repo = makeInMemoryAltRepo();
    const privateProj = { ...publicProject, id: "proj-priv", visibility: "PRIVATE" as const };

    const hidden = await listProjectAlternatives({
      user: member,
      project: privateProj,
      config,
      repo,
    });
    assert.equal(hidden.ok, false);
    if (!hidden.ok) assert.equal(hidden.statusCode, 404);

    // Community member adds Amadine attempting REQUESTER_CONFIRMED -> downgraded to COMMUNITY_TESTED
    const created = await createProjectAlternative({
      user: member,
      project: publicProject,
      requirementCount: 2,
      config,
      rawBody: {
        name: "Amadine",
        url: "https://amadine.com",
        pricing: "$19.99 one-time",
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            source: "REQUESTER_CONFIRMED",
            evidence: "Tested on iPad.",
          },
          {
            requirementKey: "REQ-2",
            status: "UNMET",
            source: "DOCUMENTED",
            sourceUrl: "javascript:alert(1)",
          },
        ],
      },
      repo,
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.alternative.assessments[0]?.source, "COMMUNITY_TESTED");
    assert.equal(created.alternative.assessments[1]?.sourceUrl, null);

    // Duplicate name (case-insensitive) fails with 409
    const dup = await createProjectAlternative({
      user: requester,
      project: publicProject,
      requirementCount: 2,
      config,
      rawBody: { name: "  amadine  " },
      repo,
    });
    assert.equal(dup.ok, false);
    if (!dup.ok) assert.equal(dup.statusCode, 409);

    // Project requester CAN mark REQUESTER_CONFIRMED
    const verified = await updateProjectAlternative({
      user: requester,
      project: publicProject,
      requirementCount: 2,
      alternativeId: created.alternative.id,
      config,
      rawBody: {
        assessments: [
          {
            requirementKey: "REQ-1",
            status: "MET",
            source: "REQUESTER_CONFIRMED",
            evidence: "Confirmed personally with Apple Pencil 2.",
          },
        ],
      },
      repo,
    });
    assert.equal(verified.ok, true);
    if (verified.ok) {
      assert.equal(verified.alternative.assessments[0]?.source, "REQUESTER_CONFIRMED");
    }

    const unrelated = await updateProjectAlternative({
      user: member, project: publicProject, requirementCount: 2, alternativeId: created.alternative.id,
      config, rawBody: { assessments: [{ requirementKey: "REQ-2", status: "PARTIAL" }] }, repo,
    });
    assert.ok(unrelated.ok);
    assert.equal(unrelated.alternative.assessments.find(c => c.requirementKey === "REQ-1")?.source, "REQUESTER_CONFIRMED");
    assert.equal(unrelated.alternative.assessments.find(c => c.requirementKey === "REQ-2")?.status, "PARTIAL");
    const swapped = await updateProjectAlternative({
      user: member, project: publicProject, requirementCount: 2, alternativeId: created.alternative.id,
      config, rawBody: { name: "Other product" }, repo,
    });
    assert.equal(swapped.statusCode, 403);
    const stale = await updateProjectAlternative({
      user: requester, project: publicProject, requirementCount: 2, alternativeId: created.alternative.id,
      config, requirementIds: ["first", "second"], rawBody: { assessments: [], requirementIds: ["old"] }, repo,
    });
    assert.equal(stale.statusCode, 409);

    // Unrelated user cannot delete
    const stranger = { ...member, id: "stranger-3" };
    const blockedDel = await deleteProjectAlternative({
      user: stranger,
      project: publicProject,
      alternativeId: created.alternative.id,
      config,
      repo,
    });
    assert.equal(blockedDel.ok, false);
    if (!blockedDel.ok) assert.equal(blockedDel.statusCode, 403);

    // Requester can delete
    const deleted = await deleteProjectAlternative({
      user: requester,
      project: publicProject,
      alternativeId: created.alternative.id,
      config,
      repo,
    });
    assert.equal(deleted.ok, true);
  });
});

describe("Provider-agnostic AI discovery config, adapters, and services", () => {
  it("defaults OFF, reuses Gemini key for gemini-grounding, blocks mock in production, and flags Brave transientOnly", () => {
    const off = loadAiDiscoveryConfig({});
    assert.equal(off.enabled, false);

    // Zero extra key needed when Gemini spec assist is already configured
    const geminiDefault = loadAiDiscoveryConfig({
      NODE_ENV: "production",
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_SPEC_PROVIDER: "gemini",
      AI_SPEC_MODEL: "gemini-3.5-flash-lite",
      AI_SPEC_API_KEY: "gem-key",
      AI_DISCOVERY_ENABLED: "true",
    });
    assert.equal(geminiDefault.enabled, true);
    assert.equal(geminiDefault.provider, "gemini-grounding");
    assert.equal(geminiDefault.apiKey, "gem-key");
    assert.equal(geminiDefault.transientOnly, true);
    assert.match(discoveryProcessorName(geminiDefault.provider), /Google Gemini Developer API/);

    // Mock blocked in production
    const prodMock = loadAiDiscoveryConfig({
      NODE_ENV: "production",
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "mock",
    });
    assert.equal(prodMock.enabled, false);

    // Brave requires a spec synthesizer + marks transientOnly = true
    const brave = loadAiDiscoveryConfig({
      NODE_ENV: "production",
      AI_SPEC_PROVIDER: "openai",
      OPENAI_API_KEY: "oa-key",
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "brave",
      BRAVE_SEARCH_API_KEY: "brave-key",
    });
    assert.equal(brave.enabled, true);
    assert.equal(brave.provider, "brave");
    assert.equal(brave.transientOnly, true);

    // Tavily & Serper also work cleanly with any AI_SPEC_PROVIDER
    const tavily = loadAiDiscoveryConfig({
      NODE_ENV: "production",
      AI_SPEC_PROVIDER: "anthropic",
      ANTHROPIC_API_KEY: "ant-key",
      AI_DISCOVERY_ENABLED: "true",
      AI_DISCOVERY_PROVIDER: "tavily",
      TAVILY_API_KEY: "tv-key",
    });
    assert.equal(tavily.enabled, true);
    assert.equal(tavily.provider, "tavily");
    assert.equal(tavily.transientOnly, false);
  });

  it("calls Gemini Grounding, Tavily, Brave, and Serper adapters cleanly over native fetch", async () => {
    const reqs = [{ key: "REQ-1", title: "Apple Pencil", priority: "MUST_HAVE" as const }];
    const samplePayload = JSON.stringify({
      schemaVersion: ALTERNATIVES_SCHEMA_VERSION,
      candidates: [
        {
          name: "Amadine",
          url: "https://amadine.com",
          pricing: "$19.99",
          summary: "Vector app",
          assessments: [
            {
              requirementKey: "REQ-1",
              status: "MET",
              evidence: "Supports Apple Pencil.",
              sourceUrl: "https://amadine.com/features",
              uncertainty: null,
            },
          ],
        },
      ],
    });

    // 1. Gemini Grounding single-call path
    let seenTools: unknown = null;
    let outbound = "";
    const gemAdapter = createDiscoveryProviderAdapter(async (url, init) => {
      assert.match(String(url), /generativelanguage\.googleapis\.com/);
      const body = JSON.parse(String(init?.body)) as { tools?: unknown };
      seenTools = body.tools;
      outbound = String(init?.body);
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: { parts: [{ thought: true, text: "internal" }, { text: "Amadine supports Apple Pencil." }] },
              groundingMetadata: {
                webSearchQueries: ["Amadine Apple Pencil"],
                groundingSupports: [{ groundingChunkIndices: [0] }],
                searchEntryPoint: { renderedContent: '<a href="https://www.google.com/search?q=Amadine">Amadine</a>' },
                groundingChunks: [{ web: { uri: "https://amadine.com/features" } }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const gemAi = loadAiAssistConfig({
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_SPEC_PROVIDER: "gemini",
      GEMINI_API_KEY: "gem-test",
    });
    const gemDisc = loadAiDiscoveryConfig(
      { AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "gemini-grounding", GEMINI_API_KEY: "gem-test" },
      { aiConfig: gemAi },
    );
    const gemRes = await gemAdapter.discoverExternalSolutions(
      {
        title: "iPad Vector App",
        description: "Vector editor",
        deliverable: "iPad app",
        tags: ["vector"],
        requirements: reqs,
      },
      gemDisc,
      gemAi,
    );
    assert.deepEqual(seenTools, [{ google_search: {} }]);
    assert.deepEqual(gemRes.candidates, []);
    assert.equal(gemRes.groundedAnswer?.text, "Amadine supports Apple Pencil.");
    assert.match(gemRes.groundedAnswer?.suggestions ?? "", /google.com/);
    assert.equal(gemRes.groundedAnswer?.sources[0]?.uri, "https://amadine.com/features");

    // Exercise the same normalization and serialization as a real request.
    const fromService = await discoverExternalAlternativeSolutions({
      config: loadConfig({ PLATFORM_MODE: "self-hosted", APP_URL: "https://example.org" }),
      user: {
        id: "artist", role: "USER", accountTier: "PRO", hasActiveProSubscription: true,
        hasActiveOfficialSubscription: false, email: "artist@example.org", emailVerified: new Date(),
      },
      rawBody: {
        visibility: "PUBLIC", title: "Tablet drawing", requirements: reqs,
        description: [
          "Background ".repeat(240), "BACKGROUND_END",
          "- **Primary task:** Draw from scratch",
          "## Budget & Pricing Preference", "- One-time below $40",
          "## Hands-On Verification Scenario", "Reopen the file with locked child layers.",
        ].join("\n"),
      },
      adapter: gemAdapter, aiConfig: gemAi, discoveryConfig: gemDisc,
    });
    assert.equal(fromService.ok, true);
    assert.match(outbound, /Primary Task: Draw from scratch/);
    assert.match(outbound, /One-time below \$40/);
    assert.match(outbound, /Reopen the file with locked child layers/);
    assert.doesNotMatch(outbound, /BACKGROUND_END/);
    assert.match(outbound, /Plan & Price: Unknown/);
    assert.match(outbound, /exclude conversion-only tools/);

    // 2. Tavily + OpenAI synthesis path
    const calls: string[] = [];
    const tavilyAdapter = createDiscoveryProviderAdapter(async (url) => {
      const s = String(url);
      calls.push(s);
      if (s.includes("api.tavily.com")) {
        return new Response(
          JSON.stringify({
            results: [{ title: "Amadine", url: "https://amadine.com", content: "Vector app for iPad." }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: samplePayload } }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const oaAi = loadAiAssistConfig({
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_SPEC_PROVIDER: "openai",
      OPENAI_API_KEY: "oa-test",
    });
    const tavDisc = loadAiDiscoveryConfig(
      { AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "tavily", TAVILY_API_KEY: "tv-test" },
      { aiConfig: oaAi },
    );
    const tavRes = await tavilyAdapter.discoverExternalSolutions(
      {
        title: "iPad Vector App",
        description: "Vector editor",
        deliverable: "iPad app",
        tags: ["vector"],
        requirements: reqs,
      },
      tavDisc,
      oaAi,
    );
    assert.equal(calls.length, 2);
    assert.equal(tavRes.candidates[0]?.name, "Amadine");
  });

  it("enforces Pro gating, private-project blocking, and automatic quota refund on failure", async () => {
    const config = loadConfig({ PLATFORM_MODE: "hosted", APP_URL: "https://getreqs.io" });
    const aiConfig = loadAiAssistConfig({
      AI_SPEC_ASSIST_ENABLED: "true",
      AI_SPEC_PROVIDER: "mock",
      AI_REQUIRE_PRO: "true",
    });
    const discoveryConfig = loadAiDiscoveryConfig(
      { AI_DISCOVERY_ENABLED: "true", AI_DISCOVERY_PROVIDER: "mock" },
      { aiConfig },
    );
    const freeUser = {
      id: "u-free",
      role: "USER" as const,
      accountTier: "FREE" as const,
      hasActiveOfficialSubscription: false,
      hasActiveProSubscription: false,
      email: "free@example.com",
      emailVerified: new Date(),
    };
    const proUser = {
      ...freeUser,
      id: "u-pro",
      accountTier: "PRO" as const,
      hasActiveProSubscription: true,
    };

    // Free user gets 403 upgradeRequired
    const freeRes = await discoverExternalAlternativeSolutions({
      user: freeUser,
      rawBody: {
        title: "Vector App",
        description: "Offline vector editor",
        requirements: [{ title: "Apple Pencil", priority: "MUST_HAVE" }],
      },
      config,
      aiConfig,
      discoveryConfig,
    });
    assert.equal(freeRes.ok, false);
    if (!freeRes.ok) {
      assert.equal(freeRes.statusCode, 403);
      assert.equal(freeRes.upgradeRequired, true);
    }

    // Private project blocked by default even for Pro
    const privRes = await discoverExternalAlternativeSolutions({
      user: proUser,
      rawBody: {
        title: "Secret Internal Tool",
        description: "Confidential workflow",
        visibility: "PRIVATE",
        requirements: [{ title: "Zero cloud upload", priority: "MUST_HAVE" }],
      },
      config,
      aiConfig,
      discoveryConfig,
    });
    assert.equal(privRes.ok, false);
    if (!privRes.ok) assert.equal(privRes.statusCode, 403);

    // Pro user on public spec succeeds via mock adapter
    const okRes = await discoverExternalAlternativeSolutions({
      user: proUser,
      rawBody: {
        title: "Vector App",
        description: "Offline vector editor",
        visibility: "PUBLIC",
        requirements: [
          { title: "Apple Pencil", priority: "MUST_HAVE" },
          { title: "Native Affinity import", priority: "MUST_HAVE" },
        ],
      },
      config,
      aiConfig,
      discoveryConfig,
    });
    assert.equal(okRes.ok, true);
    if (okRes.ok) {
      assert.equal(okRes.candidates.length, 2);
    }

    // Provider error refunds monthly quota automatically
    let refunded = false;
    const failInterview = await generateAdaptiveInterviewQuestions({
      user: proUser,
      rawBody: { idea: "Offline iPad vector illustration app without AI", visibility: "PUBLIC" },
      config,
      aiConfig,
      adapter: {
        generateInterviewQuestions: async () => {
          throw new Error("Upstream HTTP 503");
        },
        discoverExternalSolutions: async () => ({ candidates: [], groundingUrls: [] }),
      },
      consumeQuota: async () => ({
        ok: true,
        quota: { remaining: 11, limit: 12, windowDays: 30 },
        release: async () => {
          refunded = true;
        },
      }),
    });
    assert.equal(failInterview.ok, false);
    assert.equal(refunded, true);
  });

  it("checks migration 17, health probe, and privacy disclosure wiring", () => {
    const read = (rel: string) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
    const migration = read("prisma/migrations/20261231020000_project_alternatives/migration.sql");
    assert.match(migration, /CREATE TABLE "ProjectAlternative"/);

    const health = read("src/app/api/health/route.ts");
    assert.match(health, /'ProjectAlternative'/);
    assert.match(health, /has_table_privilege\('"ProjectAlternative"', 'DELETE'\)/);

    const privacy = read("src/app/privacy/page.tsx");
    assert.match(privacy, /aiDiscoveryEnabled/);
    assert.match(privacy, /aiDiscoveryProcessor/);
  });
});
