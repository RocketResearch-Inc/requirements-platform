import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadConfig } from "../src/lib/config.ts";
import { buildNotificationFeed } from "../src/lib/notifications-service.ts";
import {
  addProjectComment,
  deleteProjectComment,
  listProjectComments,
  validateProjectCommentInput,
  type ProjectCommentRecord,
} from "../src/lib/project-comments-service.ts";

const config = loadConfig({ PLATFORM_MODE: "hosted" });

const requester = {
  id: "u_req",
  email: "req@example.invalid",
  username: "requester",
  emailVerified: new Date(),
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: false,
};

const builder = {
  id: "u_builder",
  email: "builder@example.invalid",
  username: "builder",
  emailVerified: new Date(),
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: false,
};

const unverified = { ...builder, id: "u_unver", emailVerified: null };
const admin = { ...builder, id: "u_admin", role: "ADMIN" as const };
const stranger = { ...builder, id: "u_stranger", email: "stranger@example.invalid" };

const publicOpenProject = {
  id: "p_pub",
  authorId: requester.id,
  visibility: "PUBLIC" as const,
  status: "OPEN" as const,
  acceptedSolutionAuthorId: null,
  invites: [],
};

const privateOpenProject = {
  id: "p_priv",
  authorId: requester.id,
  visibility: "PRIVATE" as const,
  status: "OPEN" as const,
  acceptedSolutionAuthorId: null,
  invites: [
    {
      invitedUserId: builder.id,
      email: builder.email,
      token: "tok-1",
      expiresAt: null,
      revokedAt: null,
    },
  ],
};

describe("Project clarifying discussion service", () => {
  it("validates comment input length and rejects invalid payloads", () => {
    assert.equal(validateProjectCommentInput(null).ok, false);
    assert.equal(validateProjectCommentInput({ body: "a" }).ok, false);
    assert.equal(validateProjectCommentInput({ body: "x".repeat(2001) }).ok, false);
    assert.equal(validateProjectCommentInput({ body: "hello\0world" }).ok, false);
    const ok = validateProjectCommentInput({ body: "  Does this need offline support?  " });
    assert.deepEqual(ok, { ok: true, body: "Does this need offline support?" });
  });

  it("enforces private 404 isolation and filters hidden comments when listing", async () => {
    const records: ProjectCommentRecord[] = [
      { id: "c1", projectId: privateOpenProject.id, authorId: requester.id, body: "Visible", hiddenAt: null, createdAt: new Date() },
      { id: "c2", projectId: privateOpenProject.id, authorId: builder.id, body: "Hidden", hiddenAt: new Date(), createdAt: new Date() },
    ];
    const repo = { listByProject: async () => records };

    const denied = await listProjectComments({ user: stranger, project: privateOpenProject, config, repo });
    assert.equal(denied.ok, false);
    assert.equal(denied.statusCode, 404);

    const allowed = await listProjectComments({ user: builder, project: privateOpenProject, config, repo });
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      assert.equal(allowed.comments.length, 1);
      assert.equal(allowed.comments[0].id, "c1");
    }
  });

  it("requires verified auth, open/evaluating status, and project access to post", async () => {
    const repo = {
      createComment: async (data: { projectId: string; authorId: string; body: string }): Promise<ProjectCommentRecord> => ({
        id: "c_new",
        ...data,
        hiddenAt: null,
        createdAt: new Date(),
      }),
    };

    const guest = await addProjectComment({ user: null, project: publicOpenProject, rawBody: { body: "Hello?" }, config, repo });
    assert.equal(guest.statusCode, 401);

    const unv = await addProjectComment({ user: unverified, project: publicOpenProject, rawBody: { body: "Hello?" }, config, repo });
    assert.equal(unv.statusCode, 403);

    const privDenied = await addProjectComment({ user: stranger, project: privateOpenProject, rawBody: { body: "Hello?" }, config, repo });
    assert.equal(privDenied.statusCode, 404);

    const closed = await addProjectComment({
      user: builder,
      project: { ...publicOpenProject, status: "ACCEPTED" as const },
      rawBody: { body: "Late question" },
      config,
      repo,
    });
    assert.equal(closed.statusCode, 409);

    const created = await addProjectComment({
      user: builder,
      project: publicOpenProject,
      rawBody: { body: "Should this support PostgreSQL 18?" },
      config,
      repo,
    });
    assert.equal(created.ok, true);
    assert.equal(created.statusCode, 201);
  });

  it("allows only author, project requester, or ADMIN to hide a comment", async () => {
    const comment: ProjectCommentRecord = {
      id: "c1",
      projectId: publicOpenProject.id,
      authorId: builder.id,
      body: "Question",
      hiddenAt: null,
      createdAt: new Date(),
    };
    let hiddenCalls = 0;
    const repo = {
      findById: async (id: string) => (id === "c1" ? comment : null),
      hideComment: async () => {
        hiddenCalls++;
        return true;
      },
    };

    const forbidden = await deleteProjectComment({ user: stranger, project: publicOpenProject, commentId: "c1", config, repo });
    assert.equal(forbidden.statusCode, 403);
    assert.equal(hiddenCalls, 0);

    for (const actor of [builder, requester, admin]) {
      const res = await deleteProjectComment({ user: actor, project: publicOpenProject, commentId: "c1", config, repo });
      assert.equal(res.statusCode, 200);
    }
    assert.equal(hiddenCalls, 3);
  });

  it("merges PROJECT_COMMENT items into notification feed with discussion deep links", () => {
    const items = buildNotificationFeed({
      receivedProposals: [],
      proposalUpdates: [],
      proposalComments: [],
      privateInvites: [],
      projectComments: [
        {
          id: "pc_42",
          projectSlug: "cli-spec",
          projectTitle: "CLI Spec",
          authorLabel: "builder",
          body: "Should the CLI exit non-zero on warnings?",
          createdAt: new Date("2026-12-28T10:00:00Z"),
        },
      ],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, "PROJECT_COMMENT");
    assert.equal(items[0].href, "/projects/cli-spec#discussion-pc_42");
  });

  it("wires ProjectDiscussionPanel, health checks, and COMMENT abuse reporting", () => {
    const detailPage = readFileSync(new URL("../src/app/projects/[slug]/page.tsx", import.meta.url), "utf8");
    assert.match(detailPage, /ProjectDiscussionPanel/);

    const health = readFileSync(new URL("../src/app/api/health/route.ts", import.meta.url), "utf8");
    assert.match(health, /'ProjectComment'/);
    assert.match(health, /has_table_privilege\('"ProjectComment"', 'SELECT'\)/);

    const reports = readFileSync(new URL("../src/app/api/reports/route.ts", import.meta.url), "utf8");
    assert.match(reports, /db\.projectComment\.findUnique/);
  });
});
