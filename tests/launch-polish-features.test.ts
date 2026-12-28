import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadAiAssistConfig } from "../src/lib/ai/config.ts";
import { canAccessAiPilot } from "../src/lib/ai/pilot.ts";
import { loadConfig } from "../src/lib/config.ts";
import { buildPublicProjectJsonLd, serializeJsonLd } from "../src/lib/json-ld.ts";
import { buildMimeMessage, resolveEhloDomain } from "../src/lib/mailer.ts";

const proUser = {
  id: "u1",
  email: "pro@example.invalid",
  username: "pro_member",
  emailVerified: new Date(),
  role: "USER" as const,
  accountTier: "PRO" as const,
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: true,
};

describe("SMTP deliverability headers & EHLO domain", () => {
  it("derives a real FQDN for EHLO and never emits .local", () => {
    assert.equal(resolveEhloDomain("noreply@getreqs.io", {}), "getreqs.io");
    assert.equal(
      resolveEhloDomain("noreply@getreqs.io", { EMAIL_EHLO_DOMAIN: "mail.getreqs.io" }),
      "mail.getreqs.io",
    );
    assert.equal(
      resolveEhloDomain("user@dev.local", { APP_URL: "https://getreqs.io" }),
      "getreqs.io",
    );
    assert.equal(resolveEhloDomain("user@dev.local", { APP_URL: "http://localhost:3000" }), "localhost.localdomain");
  });

  it("includes RFC 5322 Message-ID, Auto-Submitted, and optional Reply-To headers", () => {
    const mime = buildMimeMessage({
      from: "GetReqs <noreply@getreqs.io>",
      to: "builder@example.com",
      replyTo: "support@compair.sh",
      subject: "Verify your email",
      text: "Hello\n.dotline",
      html: "<p>Hello</p>",
      boundary: "b_test",
      messageIdDomain: "getreqs.io",
      date: new Date("2026-01-01T00:00:00Z"),
    });
    assert.match(mime, /^Message-ID: <[0-9a-f-]+@getreqs\.io>\r\n/m);
    assert.match(mime, /^Reply-To: support@compair\.sh\r\n/m);
    assert.match(mime, /^Auto-Submitted: auto-generated\r\n/m);
    assert.match(mime, /^X-Auto-Response-Suppress: OOF, AutoReply\r\n/m);
    assert.ok(mime.includes("\r\n..dotline\r\n"), "leading dots must be SMTP dot-stuffed");
  });
});

describe("AI General Pro Availability & zero-training privacy flags", () => {
  const hostedRender = {
    NODE_ENV: "production",
    PLATFORM_MODE: "hosted",
    RENDER: "true",
    AI_SPEC_ASSIST_ENABLED: "true",
    AI_PIXEL_ART_ENABLED: "true",
    AI_SPEC_PROVIDER: "gemini",
    GEMINI_API_KEY: "fixture",
    IMAGE_UPLOADS_ENABLED: "true",
    IMAGE_STORAGE_BACKEND: "r2",
    R2_BUCKET: "bucket",
    R2_ACCESS_KEY_ID: "key",
    R2_SECRET_ACCESS_KEY: "secret",
    R2_ACCOUNT_ID: "acct",
  };

  it("keeps hosted Render closed by default and opens Pro GA only with AI_GENERAL_AVAILABILITY=true", () => {
    assert.equal(canAccessAiPilot(proUser, hostedRender), false);
    assert.equal(
      canAccessAiPilot(proUser, { ...hostedRender, AI_GENERAL_AVAILABILITY: "true" }),
      true,
    );

    // Explicit AI_PILOT_EMAIL always takes precedence over AI_GENERAL_AVAILABILITY
    assert.equal(
      canAccessAiPilot(proUser, {
        ...hostedRender,
        AI_GENERAL_AVAILABILITY: "true",
        AI_PILOT_EMAIL: "someone-else@example.invalid",
      }),
      false,
    );

    const gaConfig = loadAiAssistConfig({
      ...hostedRender,
      AI_GENERAL_AVAILABILITY: "true",
      AI_ALLOW_PRIVATE_PROJECTS: "true",
    });
    assert.equal(gaConfig.generalAvailability, true);
    assert.equal(gaConfig.requirePro, true);
    assert.equal(gaConfig.allowPrivateProjects, true);
  });

  it("switches privacy data-use notice when AI_ZERO_TRAINING_TERMS=true", () => {
    const unpaid = loadConfig(hostedRender);
    assert.equal(unpaid.aiZeroTrainingTerms, false);
    assert.match(unpaid.aiDataUseNotice?.text ?? "", /human reviewers/i);
    assert.ok(unpaid.aiDataUseNotice?.url);

    const paid = loadConfig({ ...hostedRender, AI_ZERO_TRAINING_TERMS: "true" });
    assert.equal(paid.aiZeroTrainingTerms, true);
    assert.match(paid.aiDataUseNotice?.text ?? "", /not used to train/i);
    assert.equal(paid.aiDataUseNotice?.url, undefined);
  });
});

describe("Public-only JSON-LD structured data & escaping", () => {
  const baseInput = {
    appUrl: "https://getreqs.io",
    appName: "GetReqs",
    slug: "cli-spec",
    title: "Offline Spec Validator </script><script>alert(1)</script>",
    description: "Validate structured requirement specs locally.",
    visibility: "PUBLIC" as const,
    status: "ACCEPTED",
    tags: ["cli", "testing"],
    voteCount: 14,
    requirementCount: 6,
    createdAt: "2026-01-01T12:00:00Z",
    updatedAt: "2026-01-02T12:00:00Z",
    authorName: "Alice",
    authorUsername: "alice",
    imageUrl: "https://getreqs.io/projects/cli-spec/og",
    acceptedSolution: {
      authorName: "Bob",
      authorUsername: "bob",
      repositoryUrl: "https://github.com/example/cli-spec",
      deliverableUrl: "https://example.com/demo",
    },
  };

  it("omits JSON-LD for PRIVATE and DRAFT projects", () => {
    assert.equal(buildPublicProjectJsonLd({ ...baseInput, visibility: "PRIVATE" }), null);
    assert.equal(buildPublicProjectJsonLd({ ...baseInput, status: "DRAFT" }), null);
  });

  it("emits CreativeWork + SoftwareSourceCode and escapes script breakout characters", () => {
    const jsonLd = buildPublicProjectJsonLd(baseInput);
    assert.ok(jsonLd);
    assert.equal(jsonLd["@type"], "CreativeWork");
    assert.equal((jsonLd.workExample as Record<string, unknown>)["@type"], "SoftwareSourceCode");

    const serialized = serializeJsonLd(jsonLd);
    assert.ok(!serialized.includes("</script>"));
    assert.ok(serialized.includes("\\u003c/script\\u003e"));
    assert.deepEqual(JSON.parse(serialized), jsonLd);
  });
});

describe("UI wiring for comparison matrix, 8-bit art on project pages, and dynamic OG safety", () => {
  it("guards dynamic project OG route with publicFeedWhere and canBrowsePublic", () => {
    const ogRoute = readFileSync(new URL("../src/app/projects/[slug]/og/route.tsx", import.meta.url), "utf8");
    assert.match(ogRoute, /canBrowsePublic\(null, config\)/);
    assert.match(ogRoute, /publicFeedWhere/);
  });

  it("wires requirement comparison matrix, quick-fill controls, and CSP-safe 8-bit art upload", () => {
    const solutionsPanel = readFileSync(new URL("../src/components/SolutionsPanel.tsx", import.meta.url), "utf8");
    assert.match(solutionsPanel, /Requirement Coverage Matrix/);
    assert.match(solutionsPanel, /Update Requirement Coverage/);

    const proposalForm = readFileSync(new URL("../src/components/SolutionProposalForm.tsx", import.meta.url), "utf8");
    assert.match(proposalForm, /Mark all MET/);
    assert.match(proposalForm, /Reset to PROPOSED/);

    const imagesMgr = readFileSync(new URL("../src/components/ProjectImagesManager.tsx", import.meta.url), "utf8");
    assert.match(imagesMgr, /Generate 8-Bit Cover Art/);
    assert.match(imagesMgr, /atob\(/);
    assert.doesNotMatch(imagesMgr, /fetch\(generatedArt\.dataUrl\)/);

    for (const page of ["projects/[slug]/page", "projects/[slug]/edit/page"]) {
      const src = readFileSync(new URL(`../src/app/${page}.tsx`, import.meta.url), "utf8");
      assert.match(src, /canAccessAiPilot\(user\)/);
    }
  });
});
