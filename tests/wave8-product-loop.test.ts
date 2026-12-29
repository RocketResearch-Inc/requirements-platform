import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { formatProjectSpecMarkdown } from "../src/lib/spec-markdown.ts";
import { buildFeedHref, parseFeedQuery, parseFeedStatus } from "../src/lib/feed-query.ts";
import { projectSocialImageUrl, selectFeedIds } from "../src/lib/feed-selection.ts";
import {
  buildActivityNotificationEmail,
  dispatchActivityNotification,
} from "../src/lib/activity-email-notifications.ts";

describe("Wave 8 product loop: Copy Spec, feed status filters, activity notifications, and public profiles", () => {
  it("uses dynamic cards only for listed projects and a generic card for cancelled ones", () => {
    const origin = "https://example.org";
    const image = (status: string, visibility = "PUBLIC") =>
      projectSocialImageUrl(origin, { slug: "test spec", status, visibility });
    for (const status of ["OPEN", "EVALUATING", "ACCEPTED"]) {
      assert.equal(image(status), origin + "/projects/test%20spec/og");
    }
    assert.equal(image("CANCELLED"), origin + "/og-card.png");
    assert.equal(image("DRAFT"), null);
    assert.equal(image("UNKNOWN"), null);
    for (const status of ["OPEN", "EVALUATING", "ACCEPTED", "CANCELLED", "DRAFT"]) {
      assert.equal(image(status, "PRIVATE"), null);
    }
  });

  it("formats structured Markdown spec for AI agents and omits URLs for private specs", () => {
    const publicMd = formatProjectSpecMarkdown({
      appName: "GetReqs",
      title: "CLI Spec Validator",
      description: "Validate project specs locally before posting.",
      deliverable: "A single-binary CLI with JSON output.",
      status: "OPEN",
      visibility: "PUBLIC",
      tags: ["cli", "typescript"],
      projectUrl: "https://getreqs.io/projects/cli-spec-validator",
      requirements: [
        { title: "Parse YAML and JSON specs", details: "Exit non-zero on schema mismatch", priority: "MUST_HAVE" },
        { title: "Emit SARIF output", priority: "NICE_TO_HAVE" },
      ],
    });
    assert.match(publicMd, /# CLI Spec Validator/);
    assert.match(publicMd, /Source: https:\/\/getreqs\.io\/projects\/cli-spec-validator/);
    assert.match(publicMd, /## Must-Have Requirements[\s\S]*- \[ \] \*\*Parse YAML and JSON specs\*\* — Exit non-zero/);
    assert.match(publicMd, /## Nice-to-Have Requirements[\s\S]*- \[ \] \*\*Emit SARIF output\*\*/);
    assert.match(publicMd, /## Desired Deliverable[\s\S]*A single-binary CLI/);

    const privateMd = formatProjectSpecMarkdown({
      appName: "GetReqs",
      title: "Internal Spec",
      description: "Internal workflow details.",
      deliverable: "Internal script.",
      status: "OPEN",
      visibility: "PRIVATE",
      tags: [],
      projectUrl: "https://getreqs.io/projects/secret-slug",
      requirements: [{ title: "Keep private", priority: "MUST_HAVE" }],
    });
    assert.match(privateMd, /Visibility: Private/);
    assert.doesNotMatch(privateMd, /secret-slug/);
  });

  it("parses and preserves feed status filters across URLs and Prisma selection", async () => {
    assert.equal(parseFeedStatus("open"), "open");
    assert.equal(parseFeedStatus("ACCEPTED"), "accepted");
    assert.equal(parseFeedStatus("bogus"), "all");
    assert.equal(parseFeedStatus(undefined), "all");

    const parsed = parseFeedQuery({ sort: "top", status: "accepted", q: "agent", tag: "codex", page: "2" });
    assert.equal(parsed.status, "accepted");
    const href = buildFeedHref("/explore", parsed);
    assert.equal(href, "/explore?sort=top&status=accepted&q=agent&tag=codex&page=2");
    assert.equal(buildFeedHref("/", { sort: "trending", status: "open" }), "/?status=open");

    const capturedWhere: Array<Record<string, unknown>> = [];
    await selectFeedIds(parseFeedQuery({ status: "open" }), new Date(), async (args) => {
      capturedWhere.push(args.where as unknown as Record<string, unknown>);
      return [];
    });
    assert.deepEqual(capturedWhere[0]?.status, { in: ["OPEN", "EVALUATING"] });

    await selectFeedIds(parseFeedQuery({ status: "accepted" }), new Date(), async (args) => {
      capturedWhere.push(args.where as unknown as Record<string, unknown>);
      return [];
    });
    assert.deepEqual(capturedWhere[1]?.status, { in: ["ACCEPTED"] });
  });

  it("gates activity emails behind opt-in env flag and never leaks private project metadata", async () => {
    let sent: Array<{ to: string; subject: string; text: string; html: string }> = [];
    const mailer = {
      async send(msg: { to: string; subject: string; text: string; html: string }) {
        sent.push(msg);
      },
    };

    const disabled = await dispatchActivityNotification(
      {
        kind: "PRIVATE_INVITE",
        recipientEmail: "builder@example.invalid",
        appName: "GetReqs",
        appUrl: "https://getreqs.io",
        inviterLabel: "@alice",
      },
      { env: {}, mailer },
    );
    assert.equal(disabled, false);
    assert.equal(sent.length, 0);

    const enabled = await dispatchActivityNotification(
      {
        kind: "SOLUTION_SUBMITTED",
        recipientEmail: "owner@example.invalid",
        appName: "GetReqs",
        appUrl: "https://getreqs.io",
        projectVisibility: "PRIVATE",
        projectTitle: "Top Secret Roadmap",
        projectSlug: "top-secret-roadmap",
        actorLabel: "@bob",
      },
      { env: { ACTIVITY_EMAIL_NOTIFICATIONS_ENABLED: "true" }, mailer },
    );
    assert.equal(enabled, true);
    assert.equal(sent.length, 1);
    assert.doesNotMatch(sent[0].subject + sent[0].text + sent[0].html, /Top Secret Roadmap|top-secret-roadmap/);
    assert.match(sent[0].text, /https:\/\/getreqs\.io\/account/);

    const pubEval = buildActivityNotificationEmail({
      kind: "SOLUTION_EVALUATED",
      recipientEmail: "bob@example.invalid",
      appName: "GetReqs",
      appUrl: "https://getreqs.io",
      projectVisibility: "PUBLIC",
      projectTitle: "Open Spec",
      projectSlug: "open-spec",
      nextStatus: "ACCEPTED",
      evaluationComment: "Shipped cleanly with <script>alert(1)</script> tests!",
    });
    assert.match(pubEval.subject, /Open Spec.*accepted/);
    assert.match(pubEval.text, /https:\/\/getreqs\.io\/projects\/open-spec/);
    assert.match(pubEval.html, /<!doctype html>/i);
    assert.match(pubEval.html, /Solution Accepted/);
    assert.match(pubEval.html, /View Accepted Solution/);
    assert.match(pubEval.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(pubEval.html, /<script/i);
    assert.doesNotMatch(pubEval.html, /<img\b/i);
    assert.ok(Buffer.byteLength(pubEval.html, "utf8") < 8192);
    for (const line of pubEval.html.split("\n")) {
      assert.ok(line.length < 900, `Expected SMTP-safe HTML line length, got ${line.length}`);
    }

    const privEval = buildActivityNotificationEmail({
      kind: "SOLUTION_EVALUATED",
      recipientEmail: "bob@example.invalid",
      appName: "GetReqs",
      appUrl: "https://getreqs.io",
      projectVisibility: "PRIVATE",
      projectTitle: "Secret Spec",
      projectSlug: "secret-spec",
      nextStatus: "CHANGES_REQUESTED",
      evaluationComment: "Confidential note XYZ",
    });
    assert.doesNotMatch(
      privEval.subject + privEval.text + privEval.html,
      /Secret Spec|secret-spec|Confidential note XYZ/,
    );
    assert.match(privEval.html, /Changes Requested/);
    assert.match(privEval.html, /Private project/);

    const privSubmit = buildActivityNotificationEmail({
      kind: "SOLUTION_SUBMITTED",
      recipientEmail: "owner@example.invalid",
      appName: "GetReqs",
      appUrl: "https://getreqs.io",
      projectVisibility: "PRIVATE",
      projectTitle: "Hidden Project",
      projectSlug: "hidden-project",
      actorLabel: "@bob",
      solutionSummary: "Private summary secret 123",
    });
    assert.doesNotMatch(
      privSubmit.subject + privSubmit.text + privSubmit.html,
      /Hidden Project|hidden-project|Private summary secret 123/,
    );
  });

  it("wires public /u/[username] portfolios safely without leaking private fields, plus CopySpecButton and project OG image", () => {
    const profileSrc = readFileSync(new URL("../src/app/u/[username]/page.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(profileSrc, /\bemail\s*:/);
    assert.match(profileSrc, /betaRemoval/);
    assert.match(profileSrc, /publicFeedWhere/);
    assert.match(profileSrc, /username: handle, \.\.\.publicPortfolioWhere/);
    assert.match(profileSrc, /!member.projects.length && !member.solutions.length/);

    const projectPageSrc = readFileSync(new URL("../src/app/projects/[slug]/page.tsx", import.meta.url), "utf8");
    assert.match(projectPageSrc, /CopySpecButton/);
    assert.ok(projectPageSrc.includes("const socialImageUrl = projectSocialImageUrl(appOrigin, outcome.project)"));
    assert.ok(projectPageSrc.includes("const publicSocialImageUrl = projectSocialImageUrl(appOrigin, record)"));
    assert.doesNotMatch(projectPageSrc, /buildProjectImageUrl\(outcome\.project\.slug/);
    // ServicePledgesPanel receives configured appName rather than hardcoding "Requirements"
    assert.match(projectPageSrc, /<ServicePledgesPanel[\s\S]*appName=\{config\.appName\}/);
    const pledgesPanelSrc = readFileSync(new URL("../src/components/ServicePledgesPanel.tsx", import.meta.url), "utf8");
    assert.doesNotMatch(pledgesPanelSrc, /Requirements never/);
    assert.match(pledgesPanelSrc, /\{appName\} never/);
    // Singular/plural count labels on project detail, public portfolio, and account pages
    assert.match(projectPageSrc, /record\._count\.solutions === 1 \? "solution" : "solutions"/);
    assert.match(profileSrc, /proj\._count\.solutions === 1 \? "solution" : "solutions"/);
    assert.match(profileSrc, /proj\._count\.requirements === 1 \? "req" : "reqs"/);
    const accountPageSrc = readFileSync(new URL("../src/app/account/page.tsx", import.meta.url), "utf8");
    assert.match(accountPageSrc, /project\._count\.solutions === 1 \? "solution" : "solutions"/);

    const sitemapSrc = readFileSync(new URL("../src/app/sitemap.ts", import.meta.url), "utf8");
    assert.match(sitemapSrc, /\.\.\.publicPortfolioWhere/);
    assert.match(sitemapSrc, /\/u\/\$\{encodeURIComponent\(member\.username\)\}/);
  });
});
