import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import {
  addSolutionComment,
  type SolutionProjectContext,
  type SolutionRecord,
} from "../src/lib/solutions-service.ts";

const now = new Date("2026-12-20T18:00:00Z");
const reviewer: EntitlementUser = {
  id: "reviewer",
  email: "reviewer@example.org",
  emailVerified: now,
  role: "ADMIN",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};
const requester: EntitlementUser = {
  ...reviewer, id: "requester", email: "requester@example.org", role: "USER",
};
const author: EntitlementUser = {
  ...reviewer, id: "author", email: "author@example.org", role: "USER",
};
const project: SolutionProjectContext = {
  id: "project",
  authorId: requester.id,
  visibility: "PRIVATE",
  status: "OPEN",
  requirementIds: [],
  invites: [{ invitedUserId: author.id, email: author.email, token: "synthetic-invite" }],
};
const solution: SolutionRecord = {
  id: "solution",
  projectId: project.id,
  authorId: author.id,
  summary: "Proposed solution",
  status: "SUBMITTED",
  createdAt: now,
  updatedAt: now,
  responses: [],
};
const params = {
  project,
  solution,
  rawBody: { body: "This is review feedback." },
  now,
};

for (const mode of ["restricted-beta", "self-enroll-beta"]) {
  const config = loadConfig({
    REQCORE_ACCESS_MODE: mode,
    BETA_ALLOWED_EMAILS: mode === "restricted-beta"
      ? [reviewer, requester, author].map((user) => user.email).join(",")
      : undefined,
  });

  test(`${mode} limits private solution comments to the participants`, async () => {
    const outcome = await addSolutionComment({
      ...params,
      user: reviewer,
      config,
      repo: { async addComment() { assert.fail("Reviewer comment must not be persisted"); } },
    });
    assert.equal(outcome.statusCode, 403);

    for (const user of [requester, author, { ...author, role: "ADMIN" as const }]) {
      await assertCommentCreated(user, config);
    }
  });
}

test("public mode retains administrator commenting on private solutions", async () => {
  await assertCommentCreated(reviewer, loadConfig({ REQCORE_ACCESS_MODE: "public" }));
});

async function assertCommentCreated(user: EntitlementUser, config: ReturnType<typeof loadConfig>) {
  const outcome = await addSolutionComment({
    ...params,
    user,
    config,
    repo: { async addComment(data) { return { ...data, id: "comment", createdAt: now }; } },
  });
  assert.ok(outcome.ok);
  assert.equal(outcome.statusCode, 201);
  assert.equal(outcome.comment.authorId, user.id);
}

for (const mode of ["restricted-beta", "self-enroll-beta"]) {
  test(mode + " denies nonparticipant reviewers on public projects, including accepted proposals", async () => {
    const config = loadConfig({ REQCORE_ACCESS_MODE: mode,
      BETA_ALLOWED_EMAILS: mode === "restricted-beta" ? reviewer.email : undefined });
    for (const status of ["SUBMITTED", "ACCEPTED"] as const) {
      const result = await addSolutionComment({
        ...params, project: { ...project, visibility: "PUBLIC" }, solution: { ...solution, status },
        config, user: reviewer, repo: { async addComment() { assert.fail("No reviewer write"); } },
      });
      assert.equal(result.statusCode, 403);
    }
  });
}
