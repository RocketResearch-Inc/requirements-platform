import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import { canManageOwnedResource, type EntitlementUser } from "../src/lib/entitlements.ts";
import { resolveProjectDetailAccess, updateProjectWithRequirements } from "../src/lib/projects-service.ts";
import { createProjectInvite, listProjectInvites, revokeProjectInvite } from "../src/lib/invites-service.ts";
import { checkUploadImageAuthorization, removeProjectImage } from "../src/lib/images-service.ts";
import { transitionServicePledge } from "../src/lib/service-pledges-service.ts";

const now = new Date("2026-12-20T18:00:00Z");
const reviewer: EntitlementUser = {
  id: "reviewer", email: "reviewer@example.org", emailVerified: now, role: "ADMIN",
  accountTier: "FREE", hasActiveOfficialSubscription: false,
};
const owner = { ...reviewer, id: "owner", email: "owner@example.org", role: "USER" as const };
const project = {
  id: "project", slug: "private-project", title: "Test project", description: "Synthetic description",
  deliverable: "Test result", requirements: [], tags: [], voteCount: 0, status: "OPEN" as const,
  authorId: owner.id, visibility: "PRIVATE" as const,
};
const forbidden = async (): Promise<never> => { throw new Error("Unexpected repository or storage access"); };
for (const mode of ["restricted-beta", "self-enroll-beta"]) {
  const config = loadConfig({
    REQCORE_ACCESS_MODE: mode,
    BETA_ALLOWED_EMAILS: mode === "restricted-beta" ? [owner.email, reviewer.email].join(",") : undefined,
  });
  const params = { user: reviewer, config, project, now };
  test(mode + " reviewers can inspect a private project without changing or sharing it", async () => {
    const review = resolveProjectDetailAccess(params);
    assert.ok(review.ok);
    assert.equal(review.permissions.canEdit, false);
    assert.equal(review.permissions.canManageInvites, false);
    const regular = resolveProjectDetailAccess({ ...params, user: owner });
    assert.ok(regular.ok && regular.permissions.canEdit && regular.permissions.canManageInvites);
    const edit = await updateProjectWithRequirements({
      ...params, existingProject: project, rawBody: { visibility: "PUBLIC" }, repo: { updateProject: forbidden },
    });
    assert.equal(edit.statusCode, 403);
    const repo = {
      findUserIdByEmail: forbidden, createInvite: forbidden, revokeInvite: forbidden,
      listInvites: forbidden, findInviteById: forbidden,
    };
    assert.equal((await listProjectInvites({ ...params, repo })).statusCode, 403);
    assert.equal((await createProjectInvite({ ...params, repo, rawBody: { email: owner.email } })).statusCode, 403);
    assert.equal((await revokeProjectInvite({ ...params, repo, inviteId: "share" })).statusCode, 403);
  });

  test(mode + " reviewers cannot delete another person's images or change a donor's pledge", async () => {
    const deletion = await removeProjectImage({
      ...params, imageId: "image", repo: { findById: forbidden, deleteImage: forbidden }, store: { remove: forbidden },
    });
    assert.equal(deletion.statusCode, 403);
    assert.equal(checkUploadImageAuthorization({ ...params, user: owner }).ok, false);
    for (const action of ["WITHDRAW", "MARK_DELEGATED"] as const) {
      const outcome = await transitionServicePledge({
        ...params, action, pledgeId: "pledge", repo: {
          findById: async () => ({
            id: "pledge", projectId: project.id, donorId: owner.id, status: "PLEDGED",
            serviceName: "Test", scopeSummary: "Synthetic", quotaLabel: "Sample", delegationNotes: null,
            createdAt: now, delegatedAt: null, withdrawnAt: null, expiresAt: null,
          }),
          updatePledgeStatus: forbidden,
        },
      });
      assert.equal(outcome.statusCode, 403);
    }
  });
}

test("public mode retains its existing admin controls and read-only preview cannot mutate", () => {
  assert.equal(canManageOwnedResource(reviewer, owner.id, loadConfig({ REQCORE_ACCESS_MODE: "public" })), true);
  assert.equal(canManageOwnedResource(owner, owner.id, loadConfig({ ALLOW_READ_ONLY_PREVIEW: "true" })), false);
});
