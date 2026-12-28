import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/lib/config.ts";
import {
  buildCoverageTemplateJson,
  parseCoverageReportJson,
} from "../src/lib/coverage-import.ts";
import {
  buildPortableSpecDocument,
  formatProjectSpecMarkdown,
} from "../src/lib/spec-markdown.ts";

describe("Portable spec JSON, deterministic REQ-N keys, and optional coverage JSON import", () => {
  const sampleReqs = [
    { id: "req_a", order: 0, title: "Support offline mode", details: "No network calls", priority: "MUST_HAVE" as const },
    { id: "req_b", order: 1, title: "Export SARIF report", details: null, priority: "NICE_TO_HAVE" as const },
  ];

  it("builds deterministic REQ-N keys in both Markdown and portable JSON while omitting private URLs", () => {
    const pubDoc = buildPortableSpecDocument({
      appName: "GetReqs",
      slug: "offline-checker",
      title: "Offline Checker",
      description: "Check specs locally.",
      deliverable: "CLI binary",
      status: "OPEN",
      visibility: "PUBLIC",
      tags: ["cli"],
      requirements: sampleReqs,
      projectUrl: "https://getreqs.io/projects/offline-checker",
    });

    assert.equal(pubDoc.schemaVersion, "getreqs.spec.v1");
    assert.equal(pubDoc.url, "https://getreqs.io/projects/offline-checker");
    assert.deepEqual(
      pubDoc.requirements.map((r) => ({ key: r.key, id: r.id })),
      [
        { key: "REQ-1", id: "req_a" },
        { key: "REQ-2", id: "req_b" },
      ],
    );
    assert.equal(pubDoc.coverageImportSchema.schemaVersion, "getreqs.coverage.v1");
    assert.equal(pubDoc.coverageImportSchema.responses[0].requirement, "REQ-1");

    const privDoc = buildPortableSpecDocument({
      appName: "GetReqs",
      slug: "secret-spec",
      title: "Secret",
      description: "Private context",
      deliverable: "Internal tool",
      status: "OPEN",
      visibility: "PRIVATE",
      tags: [],
      requirements: sampleReqs,
      projectUrl: "https://getreqs.io/projects/secret-spec",
    });
    assert.equal(privDoc.url, null);

    const md = formatProjectSpecMarkdown({
      appName: "GetReqs",
      slug: "offline-checker",
      title: "Offline Checker",
      description: "Check specs locally.",
      deliverable: "CLI binary",
      status: "OPEN",
      visibility: "PUBLIC",
      tags: ["cli"],
      requirements: sampleReqs,
      projectUrl: "https://getreqs.io/projects/offline-checker",
      specJsonUrl: "https://getreqs.io/api/projects/offline-checker/spec",
    });
    assert.match(md, /\[REQ-1\]/);
    assert.match(md, /\[REQ-2\]/);
    assert.match(md, /Spec JSON: https:\/\/getreqs\.io\/api\/projects\/offline-checker\/spec/);
  });

  it("parses coverage JSON by REQ-N key, DB id, or title and normalizes status aliases safely", () => {
    const template = buildCoverageTemplateJson(sampleReqs);
    const parsedTemplate = parseCoverageReportJson(template, sampleReqs);
    assert.equal(parsedTemplate.ok, true);
    if (parsedTemplate.ok) {
      assert.equal(parsedTemplate.matchedCount, 2);
      assert.equal(parsedTemplate.updates.req_a.status, "PROPOSED");
      assert.equal(parsedTemplate.updates.req_b.status, "PROPOSED");
    }

    const mixed = parseCoverageReportJson(
      JSON.stringify({
        summary: "Implemented offline checker with full unit test coverage.",
        coverage: [
          { requirement: "req-1", result: "PASSED", evidence: "Verified with network disabled" },
          { title: "export sarif report", status: "in-progress", notes: "Draft emitter added" },
          { requirement: "REQ-99", status: "MET", notes: "Unknown requirement" },
        ],
      }),
      sampleReqs,
    );
    assert.equal(mixed.ok, true);
    if (mixed.ok) {
      assert.equal(mixed.matchedCount, 2);
      assert.deepEqual(mixed.unmatchedEntries, ["REQ-99"]);
      assert.equal(mixed.updates.req_a.status, "MET");
      assert.equal(mixed.updates.req_a.notes, "Verified with network disabled");
      assert.equal(mixed.updates.req_b.status, "PARTIAL");
      assert.equal(mixed.suggestedSummary, "Implemented offline checker with full unit test coverage.");
    }

    assert.equal(parseCoverageReportJson("not json", sampleReqs).ok, false);
    assert.equal(parseCoverageReportJson("[]", sampleReqs).ok, false);
    assert.equal(parseCoverageReportJson(JSON.stringify([{ requirement: "REQ-999", status: "MET" }]), sampleReqs).ok, false);
  });

  it("rejects stale identifiers, conflicting titles, duplicate results and mistaken spec imports", () => {
    const template = JSON.parse(buildCoverageTemplateJson(sampleReqs));
    assert.equal(template.responses[0].requirementItemId, "req_a");
    assert.equal(parseCoverageReportJson(JSON.stringify(template), [...sampleReqs].reverse()).ok, false);
    const row = { requirementItemId: "req_a", requirement: "REQ-1", title: sampleReqs[0].title, status: "MET" };
    for (const invalid of [
      [{ ...row, id: "req_b" }], [{ ...row, key: "REQ-2" }],
      [{ ...row, requirementItemId: "other" }], [{ ...row, requirementItemId: null }],
      [{ ...row, requirement: "REQ-2" }], [{ ...row, title: "stale title" }],
      [row, { requirement: "REQ-1" }], { schemaVersion: "getreqs.spec.v1", requirements: [row] },
    ]) assert.equal(parseCoverageReportJson(JSON.stringify(invalid), sampleReqs).ok, false);
    assert.equal(parseCoverageReportJson(JSON.stringify([row]), sampleReqs).ok, true);
    const duplicateTitles = sampleReqs.map((r) => ({ ...r, title: "Duplicate" }));
    assert.equal(parseCoverageReportJson('[{"title":"duplicate","status":"MET"}]', duplicateTitles).ok, false);
  });

  it("keeps external spec alignment tool strictly opt-in and HTTPS-only", () => {
    assert.equal(loadConfig({}).specAlignmentTool, null);
    assert.equal(loadConfig({ SPEC_ALIGNMENT_TOOL_URL: "http://compair.sh" }).specAlignmentTool, null);
    assert.equal(loadConfig({ SPEC_ALIGNMENT_TOOL_URL: "javascript:alert(1)" }).specAlignmentTool, null);

    const configured = loadConfig({ SPEC_ALIGNMENT_TOOL_URL: "https://www.compair.sh" });
    assert.deepEqual(configured.specAlignmentTool, {
      name: "Intention Ally",
      url: "https://www.compair.sh/",
    });

    const custom = loadConfig({
      SPEC_ALIGNMENT_TOOL_URL: "https://ally.example.com/check",
      SPEC_ALIGNMENT_TOOL_NAME: "Custom Verifier",
    });
    assert.deepEqual(custom.specAlignmentTool, {
      name: "Custom Verifier",
      url: "https://ally.example.com/check",
    });
  });

  it("enforces project access and no-store headers on /api/projects/[slug]/spec", () => {
    const specRoute = readFileSync(new URL("../src/app/api/projects/[slug]/spec/route.ts", import.meta.url), "utf8");
    assert.match(specRoute, /canBrowsePublic\(user, config\)/);
    assert.match(specRoute, /resolveProjectDetailAccess/);
    assert.match(specRoute, /private, no-store, max-age=0/);
  });
});
