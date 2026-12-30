import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { saveRequirementDraft, loadRequirementDraft } from "../src/lib/draft-storage.ts";
import { describe, it } from "node:test";
import { buildLlmsTxt, isPublicDiscoveryEnabled } from "../src/lib/discovery.ts";
import {
  buildSiteGraphJsonLd,
  buildTopicCollectionJsonLd,
  serializeJsonLd,
} from "../src/lib/json-ld.ts";
import {
  SPEC_BUILDER_PRESETS,
  buildClientSpecExports,
  evaluateSpecCompleteness,
} from "../src/lib/spec-builder.ts";
import {
  TOPIC_MIN_PUBLIC_SPECS,
  aggregateTopics,
  describeTopic,
  normalizeTopicSlug,
  selectQualifiedTopics,
} from "../src/lib/topics.ts";

describe("Programmatic criteria-gated topic hubs", () => {
  it("normalizes valid slugs and rejects malformed or unsafe tags", () => {
    assert.equal(normalizeTopicSlug("  AI-Agents "), "ai-agents");
    assert.equal(normalizeTopicSlug("cli"), "cli");
    assert.equal(normalizeTopicSlug(""), null);
    assert.equal(normalizeTopicSlug("../etc"), null);
    assert.equal(normalizeTopicSlug("bad tag"), null);
    assert.equal(normalizeTopicSlug("-leading-dash"), null);
    assert.equal(normalizeTopicSlug("a".repeat(40)), null);
  });

  it("only qualifies topics that reach TOPIC_MIN_PUBLIC_SPECS public specs", () => {
    const projects = [
      {
        slug: "spec-1",
        status: "OPEN",
        tags: ["ai-agents", "cli", "rare-tag"],
        voteCount: 5,
        updatedAt: "2026-12-28T10:00:00.000Z",
        solutionCount: 0,
      },
      {
        slug: "spec-2",
        status: "ACCEPTED",
        tags: ["ai-agents", "cli"],
        voteCount: 8,
        updatedAt: "2026-12-29T12:00:00.000Z",
        solutionCount: 2,
      },
      {
        slug: "spec-3",
        status: "OPEN",
        tags: ["ai-agents", "developer-tools"],
        voteCount: 3,
        updatedAt: "2026-12-27T08:00:00.000Z",
        solutionCount: 1,
      },
    ];

    assert.equal(TOPIC_MIN_PUBLIC_SPECS, 3);
    const all = aggregateTopics(projects, "GetReqs");
    const aiAgents = all.find((t) => t.slug === "ai-agents");
    const cli = all.find((t) => t.slug === "cli");
    assert.ok(aiAgents);
    assert.equal(aiAgents.qualified, true);
    assert.equal(aiAgents.totalSpecs, 3);
    assert.equal(aiAgents.openSpecs, 2);
    assert.equal(aiAgents.acceptedSpecs, 1);
    assert.equal(aiAgents.totalVotes, 16);
    assert.equal(aiAgents.totalSolutions, 3);
    assert.equal(aiAgents.latestUpdatedAt.toISOString(), "2026-12-29T12:00:00.000Z");
    assert.ok(aiAgents.relatedTopics.includes("cli"));

    assert.ok(cli);
    assert.equal(cli.qualified, false);
    assert.equal(cli.totalSpecs, 2);

    const qualified = selectQualifiedTopics(projects, "GetReqs");
    assert.deepEqual(
      qualified.map((t) => t.slug),
      ["ai-agents"],
    );
  });

  it("provides curated copy for known topics and clean fallback descriptions for organic ones", () => {
    const known = describeTopic("ai-agents", "GetReqs");
    assert.equal(known.label, "AI Agents");
    assert.match(known.description, /AI coding agents/i);

    const organic = describeTopic("bioinformatics-cli", "GetReqs");
    assert.equal(organic.label, "Bioinformatics Cli");
    assert.match(organic.description, /Bioinformatics Cli/);
    assert.match(organic.description, /GetReqs/);
  });
});

describe("Free browser-only Spec Builder engine", () => {
  it("scores empty drafts low and starter presets as Ready to share", () => {
    const emptyReport = evaluateSpecCompleteness({
      title: "",
      description: "",
      deliverable: "",
      acceptanceChecks: "",
      tagsText: "",
      requirements: [],
    });
    assert.equal(emptyReport.score, 0);
    assert.equal(emptyReport.grade, "Needs detail");

    for (const preset of SPEC_BUILDER_PRESETS) {
      const report = evaluateSpecCompleteness(preset.draft);
      assert.ok(
        report.score >= 85,
        `Preset ${preset.id} should score >= 85, got ${report.score}`,
      );
      assert.equal(report.grade, "Ready to share");
    }
  });

  it("exports valid AI Markdown and getreqs.spec.v1 JSON without auth or server state", () => {
    const preset = SPEC_BUILDER_PRESETS[0];
    const exported = buildClientSpecExports(preset.draft, "GetReqs");
    assert.match(exported.markdown, /REQ-1/);
    assert.match(exported.markdown, /## Must-Have Requirements/);
    assert.match(exported.markdown, /## Acceptance Verification Checks/);
    const parsed = JSON.parse(exported.specJson) as {
      schemaVersion: string;
      requirements: Array<{ key: string }>;
      tags: string[];
    };
    assert.equal(parsed.schemaVersion, "getreqs.spec.v1");
    assert.equal(parsed.requirements[0]?.key, "REQ-1");
    assert.ok(parsed.tags.includes("cli"));
  });
});

describe("Discovery helpers, llms.txt, JSON-LD, and route safety wiring", () => {
  it("gates public discovery strictly off on preview, auth-required, and closed-beta instances", () => {
    assert.equal(
      isPublicDiscoveryEnabled({
        allowReadOnlyPreview: false,
        requireAuthToBrowse: false,
        restrictedBeta: true,
        selfEnrollBeta: true,
      }),
      true,
    );
    assert.equal(
      isPublicDiscoveryEnabled({
        allowReadOnlyPreview: true,
        requireAuthToBrowse: false,
        restrictedBeta: false,
        selfEnrollBeta: false,
      }),
      false,
    );
    assert.equal(
      isPublicDiscoveryEnabled({
        allowReadOnlyPreview: false,
        requireAuthToBrowse: true,
        restrictedBeta: false,
        selfEnrollBeta: false,
      }),
      false,
    );
    assert.equal(
      isPublicDiscoveryEnabled({
        allowReadOnlyPreview: false,
        requireAuthToBrowse: false,
        restrictedBeta: true,
        selfEnrollBeta: false,
      }),
      false,
    );
  });

  it("builds clean llms.txt and XSS-safe JSON-LD graphs", () => {
    const txt = buildLlmsTxt({
      appName: "GetReqs",
      appUrl: "https://getreqs.io",
      description: "Share software ideas and compare working solutions.",
      openSourceRepoUrl: "https://github.com/RocketResearch-Inc/requirements-platform",
      qualifiedTopics: [{ slug: "ai-agents", label: "AI Agents", totalSpecs: 4 }],
      recentProjects: [
        {
          slug: "drift-monitor",
          title: "AI coding agent drift monitor",
          status: "ACCEPTED",
          requirementCount: 7,
          voteCount: 12,
        },
      ],
    });
    assert.match(txt, /# GetReqs/);
    assert.match(txt, /https:\/\/getreqs\.io\/post-an-idea/);
    assert.match(txt, /https:\/\/getreqs\.io\/ai-coding-specs/);
    assert.match(txt, /https:\/\/getreqs\.io\/spec-builder/);
    assert.match(txt, /https:\/\/getreqs\.io\/topics\/ai-agents/);
    assert.match(txt, /https:\/\/getreqs\.io\/projects\/drift-monitor/);

    const siteGraph = serializeJsonLd(
      buildSiteGraphJsonLd({
        appUrl: "https://getreqs.io",
        appName: "GetReqs",
        description: "Test <script>desc</script>",
        featureList: ["Structured specs"],
      }),
    );
    assert.doesNotMatch(siteGraph, /<script>/);
    assert.match(siteGraph, /"SoftwareApplication"/);
    assert.match(siteGraph, /"Organization"/);

    const topicLd = serializeJsonLd(
      buildTopicCollectionJsonLd({
        appUrl: "https://getreqs.io",
        appName: "GetReqs",
        slug: "ai-agents",
        label: "AI Agents",
        description: "Specs for AI agents",
        items: [{ slug: "drift-monitor", title: "Drift Monitor" }],
      }),
    );
    assert.match(topicLd, /"CollectionPage"/);
    assert.match(topicLd, /"ItemList"/);
  });

  it("wires publicFeedWhere, canBrowsePublic, and sitemap/discovery routes safely", () => {
    const read = (rel: string) => readFileSync(new URL("../" + rel, import.meta.url), "utf8");
    for (const route of [
      "src/app/post-an-idea/page.tsx",
      "src/app/ai-coding-specs/page.tsx",
      "src/app/topics/[tag]/page.tsx",
      "src/app/llms.txt/route.ts",
    ]) {
      const src = read(route);
      assert.match(src, /publicFeedWhere/, `${route} must filter exclusively by publicFeedWhere`);
      assert.match(src, /isPublicDiscoveryEnabled/, `${route} must check isPublicDiscoveryEnabled`);
    }

    const topicPage = read("src/app/topics/[tag]/page.tsx");
    assert.match(topicPage, /TOPIC_MIN_PUBLIC_SPECS/);
    assert.match(topicPage, /robots:\s*\{\s*index:\s*false/);

    const sitemapSrc = read("src/app/sitemap.ts");
    assert.match(sitemapSrc, /\/post-an-idea/);
    assert.match(sitemapSrc, /\/ai-coding-specs/);
    assert.match(sitemapSrc, /\/spec-builder/);
    assert.match(sitemapSrc, /selectQualifiedTopics/);
  });
});

describe("Discovery release regressions", () => {
  const read = (name: string) => readFileSync(new URL("../src/" + name, import.meta.url), "utf8");

  it("preserves acceptance checks and details without leaving the builder on failure", () => {
    const draft = SPEC_BUILDER_PRESETS[0].draft;
    assert.ok(draft.acceptanceChecks);
    let data = "";
    const storage = { setItem: (_: string, v: string) => { data = v; }, getItem: () => data };
    saveRequirementDraft({ ...draft, tags: [], visibility: "PUBLIC", bountyAmountCents: 0,
      requirements: [{ title: "CLI check", details: "Run offline", priority: "MUST_HAVE" }] }, storage);
    const restored = loadRequirementDraft(storage);
    assert.equal(restored?.acceptanceChecks, draft.acceptanceChecks);
    assert.equal(restored?.requirements[0].details, "Run offline");
    const handoff = read("components/SpecBuilderWorkbench.tsx").split("function handlePublishHandoff()")[1].split("return (")[0];
    assert.match(handoff, /acceptanceChecks: draft.acceptanceChecks/);
    assert.match(handoff, /if \(draftStorageEnabled\)[\s\S]*saveRequirementDraft[\s\S]*router.push/);
    assert.doesNotMatch(handoff.split("catch")[1], /router.push|clipboard/);
    assert.match(read("components/QuickAddComposer.tsx"), /setAcceptanceChecks\(reconciled.draft.acceptanceChecks/);
  });

  it("keeps topic eligibility independent of project windows and protects list markup", () => {
    const projects = Array.from({ length: 503 }, (_, n) => ({
      slug: "sample-" + n, tags: [n < 500 ? "general" : "constructor"], updatedAt: new Date(),
      voteCount: 0, status: "OPEN",
    }));
    const topics = selectQualifiedTopics(projects, "Example");
    assert.equal(topics.find(t => t.slug === "constructor")?.label, "Constructor");
    assert.doesNotMatch(read("app/sitemap.ts").split("const qualifiedTopics")[0], /take:\s*500/);
    assert.doesNotMatch(read("app/llms.txt/route.ts").split("const topicProjects")[1].split("const qualifiedTopics")[0], /take:/);
    const body = buildLlmsTxt({ appName: "Example", appUrl: "https://example.org", description: "test",
      qualifiedTopics: topics, recentProjects: [{ ...projects[0], title: "draft](bad)\n## injected", requirementCount: 1 }] });
    assert.ok(body.includes("/topics/constructor"));
    assert.ok(!body.includes("\n## injected") && !body.includes("draft](bad)"));
  });
});
