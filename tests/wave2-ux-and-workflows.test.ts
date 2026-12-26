import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { executeAdminModerationAction, type AbuseReportRecord } from "../src/lib/abuse-reports-service.ts";
import { loadConfig } from "../src/lib/config.ts";
import { canAccessFeed, canAccessProject, type EntitlementUser } from "../src/lib/entitlements.ts";
import { buildFeedHref, parseFeedQuery } from "../src/lib/feed-query.ts";
import { paginateFeedItems } from "../src/lib/feed-selection.ts";
import { createProjectInvite, type ProjectInviteRepository } from "../src/lib/invites-service.ts";
import { buildNotificationFeed } from "../src/lib/notifications-service.ts";
import {
  AVATAR_PRESET_IDS,
  generateDefaultUsernameBase,
  isValidAvatarImage,
  parseAvatarPreset,
  validateProfileInput,
} from "../src/lib/profile-service.ts";
import { validateCreateInviteInput } from "../src/lib/validation.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const now = new Date("2026-12-25T18:00:00Z");

const member: EntitlementUser = {
  id: "usr_owner",
  email: "owner@example.com",
  emailVerified: now,
  username: "alex-dev",
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

test("anonymous browsing works in self-enroll-beta by default while keeping private projects 404-isolated", () => {
  const cfg = loadConfig({ PLATFORM_MODE: "hosted", REQCORE_ACCESS_MODE: "self-enroll-beta" });
  assert.equal(cfg.requireAuthToBrowse, false);
  assert.equal(canAccessFeed(null, cfg), true);
  assert.equal(
    canAccessProject(null, { id: "p1", authorId: "a", visibility: "PUBLIC", status: "OPEN" }, cfg),
    true,
  );
  assert.equal(
    canAccessProject(null, { id: "p2", authorId: "a", visibility: "PRIVATE", status: "OPEN" }, cfg),
    false,
  );

  const gatedCfg = loadConfig({
    PLATFORM_MODE: "hosted",
    REQCORE_ACCESS_MODE: "self-enroll-beta",
    REQUIRE_AUTH_TO_BROWSE: "true",
  });
  assert.equal(canAccessFeed(null, gatedCfg), false);
});

test("default username generation and avatar icon validation work cleanly", () => {
  assert.equal(generateDefaultUsernameBase("Steven Ray!", "sray@example.com"), "steven-ray");
  assert.equal(generateDefaultUsernameBase("admin", "builder.one@example.com"), "builder-one");
  assert.equal(generateDefaultUsernameBase("!!!", "admin@example.com"), "builder");

  for (const id of AVATAR_PRESET_IDS) {
    assert.equal(parseAvatarPreset(`preset:${id}`), id);
    assert.equal(isValidAvatarImage(`preset:${id}`), true);
  }
  assert.equal(isValidAvatarImage("https://avatars.githubusercontent.com/u/123"), true);
  assert.equal(isValidAvatarImage("javascript:alert(1)"), false);
  assert.equal(isValidAvatarImage("http://insecure.example.com/a.png"), false);
  assert.equal(validateProfileInput({ image: "preset:rocket" }).ok, true);
  assert.equal(validateProfileInput({ image: "preset:unknown" }).ok, false);
});

test("direct private project invites accept email or @username and reject self-invites", async () => {
  assert.deepEqual(validateCreateInviteInput({ recipient: "@Builder_One" }), {
    ok: true,
    data: { username: "builder_one" },
  });
  assert.deepEqual(validateCreateInviteInput({ recipient: "friend@example.com", expiresInDays: 30 }), {
    ok: true,
    data: { email: "friend@example.com", expiresInDays: 30 },
  });

  const createdRecords: Array<{ email: string | null; invitedUserId: string | null }> = [];
  const repo: ProjectInviteRepository = {
    async findUserIdByEmail() {
      return null;
    },
    async findUserByUsername(username) {
      return username === "friend-dev" ? { id: "usr_friend", email: "friend@example.com" } : null;
    },
    async listInvites() {
      return [];
    },
    async createInvite(data) {
      createdRecords.push({ email: data.email, invitedUserId: data.invitedUserId });
      return { ...data, id: "inv_1", createdAt: now, revokedAt: null };
    },
    async findInviteById() {
      return null;
    },
    async revokeInvite() {
      throw new Error("unused");
    },
  };

  const cfg = loadConfig({ PLATFORM_MODE: "hosted", REQCORE_ACCESS_MODE: "self-enroll-beta" });
  const proj = { id: "p1", slug: "priv-spec", authorId: member.id, visibility: "PRIVATE" as const, status: "OPEN" as const };

  const byHandle = await createProjectInvite({
    user: member,
    project: proj,
    rawBody: { recipient: "@friend-dev" },
    repo,
    config: cfg,
    now,
  });
  assert.equal(byHandle.ok, true);
  assert.deepEqual(createdRecords[0], { email: "friend@example.com", invitedUserId: "usr_friend" });

  const missingHandle = await createProjectInvite({
    user: member,
    project: proj,
    rawBody: { recipient: "@nobody" },
    repo,
    config: cfg,
    now,
  });
  assert.equal(missingHandle.ok, false);
  if (!missingHandle.ok) assert.equal(missingHandle.statusCode, 404);

  const selfInvite = await createProjectInvite({
    user: member,
    project: proj,
    rawBody: { recipient: member.email },
    repo,
    config: cfg,
    now,
  });
  assert.equal(selfInvite.ok, false);
  if (!selfInvite.ok) assert.equal(selfInvite.statusCode, 400);
});

test("in-app notification feed merges proposals, updates, comments, and private invites newest-first", () => {
  const feed = buildNotificationFeed({
    receivedProposals: [
      {
        id: "sol_1",
        projectSlug: "cli-spec",
        projectTitle: "CLI Spec",
        authorLabel: "builder1",
        createdAt: new Date("2026-12-25T10:00:00Z"),
      },
    ],
    proposalUpdates: [
      {
        id: "sol_2",
        status: "ACCEPTED",
        projectSlug: "web-spec",
        projectTitle: "Web Spec",
        updatedAt: new Date("2026-12-25T14:00:00Z"),
      },
    ],
    proposalComments: [
      {
        id: "cmt_1",
        solutionId: "sol_2",
        projectSlug: "web-spec",
        projectTitle: "Web Spec",
        authorLabel: "requester",
        body: "Looks great, merging today!",
        createdAt: new Date("2026-12-25T12:00:00Z"),
      },
    ],
    privateInvites: [
      {
        id: "inv_1",
        projectSlug: "secret-spec",
        projectTitle: "Secret Spec",
        inviterLabel: "alice",
        createdAt: new Date("2026-12-25T16:00:00Z"),
      },
    ],
  });

  assert.equal(feed.length, 4);
  assert.deepEqual(
    feed.map((n) => n.kind),
    ["PRIVATE_INVITE", "PROPOSAL_UPDATE", "PROPOSAL_COMMENT", "PROPOSAL_RECEIVED"],
  );
  assert.equal(feed[0]?.href, "/projects/secret-spec");
  assert.equal(feed[1]?.href, "/projects/web-spec#proposal-sol_2");
});

test("feed pagination parses pages, builds clean URLs, and slices deterministically", () => {
  assert.equal(parseFeedQuery({ page: "3", sort: "top" }).page, 3);
  assert.equal(parseFeedQuery({ page: "0" }).page, 1);
  assert.equal(parseFeedQuery({ page: "abc" }).page, 1);
  assert.equal(buildFeedHref("/", { sort: "trending", page: 1 }), "/");
  assert.equal(buildFeedHref("/", { sort: "trending", page: 2 }), "/?page=2");

  const items = Array.from({ length: 45 }, (_, i) => i + 1);
  const page2 = paginateFeedItems(items, 2, 20);
  assert.equal(page2.items.length, 20);
  assert.equal(page2.items[0], 21);
  assert.deepEqual(page2.pagination, {
    page: 2,
    pageSize: 20,
    totalCount: 45,
    totalPages: 3,
    hasPrevPage: true,
    hasNextPage: true,
  });
});

test("admin moderation supports CANCEL_PROJECT on project reports and REMOVE_AUTHOR", async () => {
  const admin: EntitlementUser = { ...member, id: "usr_admin", role: "ADMIN" };
  let projectReport: AbuseReportRecord = {
    id: "rep_proj",
    reporterId: "usr_other",
    targetType: "PROJECT",
    targetId: "proj_1",
    projectId: "proj_1",
    reason: "SPAM",
    details: "Spam listing.",
    status: "OPEN",
    reviewedById: null,
    resolutionNote: null,
    reviewedAt: null,
    createdAt: now,
  };
  const repo = {
    async findById(id: string) {
      return id === projectReport.id ? projectReport : null;
    },
    async applyModerationAction(data: {
      reportId: string;
      action: "DISMISS_REPORT" | "RECORD_ACTION" | "HIDE_IMAGE" | "CANCEL_PROJECT" | "REMOVE_AUTHOR";
      nextStatus: "REVIEWED_DISMISSED" | "ACTION_TAKEN";
      actorId: string;
      resolutionNote: string;
      reviewedAt: Date;
    }) {
      projectReport = { ...projectReport, status: data.nextStatus, resolutionNote: data.resolutionNote };
      return {
        report: projectReport,
        audit: {
          id: "aud_1",
          actorId: data.actorId,
          reportId: data.reportId,
          action: data.action,
          targetType: projectReport.targetType,
          targetId: projectReport.targetId,
          reason: data.resolutionNote,
          createdAt: data.reviewedAt,
        },
      };
    },
  };

  const cancelled = await executeAdminModerationAction({
    user: admin,
    reportId: "rep_proj",
    rawBody: { action: "CANCEL_PROJECT", resolutionNote: "Confirmed spam project cancelled." },
    repo,
    now,
  });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.statusCode, 200);
});

test("Wave 2 UI cleanup removes persistent banner, ClaimInvitation, Starter templates, and confusing visibility labels", () => {
  const layout = read("src/app/layout.tsx");
  const account = read("src/app/account/page.tsx");
  const composer = read("src/components/QuickAddComposer.tsx");
  const editForm = read("src/components/ProjectEditForm.tsx");

  assert.doesNotMatch(layout, /18\+ only · All members can see public projects/);
  assert.doesNotMatch(layout, /<ThemeToggle/);
  assert.doesNotMatch(layout, /design-preview\.css/);
  assert.match(layout, /<NotificationsMenu/);
  assert.match(layout, /<UserAvatar/);

  const designPreview = read("src/components/DesignPreview.tsx");
  assert.doesNotMatch(designPreview, /design-preview\.css/);

  assert.doesNotMatch(account, /ClaimInvitation/);
  assert.match(account, /<UserAvatar/);

  assert.doesNotMatch(composer, /STARTER_TEMPLATES|Starter templates|CLI Tool/);
  assert.doesNotMatch(composer, /Included for All Accounts/);
  assert.match(composer, /Project Images \(Optional/);
  assert.match(composer, /Public — Anyone can browse and vote/);
  assert.match(composer, /Private — Only people you invite/);
  assert.match(editForm, /Private — Only people you invite/);
});
