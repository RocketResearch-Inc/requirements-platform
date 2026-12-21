import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { EntitlementUser, ProjectPolicySubject } from "../src/lib/entitlements.ts";
import { toggleProjectVote, type ProjectVoteRepository } from "../src/lib/votes-service.ts";

function makeInMemoryVoteRepo(): ProjectVoteRepository {
  const votesByProject = new Map<string, Set<string>>();
  return {
    async toggleVote(userId, projectId) {
      let voters = votesByProject.get(projectId);
      if (!voters) {
        voters = new Set();
        votesByProject.set(projectId, voters);
      }
      if (voters.has(userId)) {
        voters.delete(userId);
        return { voted: false, voteCount: voters.size };
      }
      voters.add(userId);
      return { voted: true, voteCount: voters.size };
    },
  };
}

const verifiedFreeUser: EntitlementUser = {
  id: "u-free",
  email: "jordan@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const unverifiedUser: EntitlementUser = {
  ...verifiedFreeUser,
  id: "u-unverified",
  emailVerified: null,
};

const secondUser: EntitlementUser = {
  ...verifiedFreeUser,
  id: "u-second",
  email: "alex@example.com",
};

const publicOpenProject: ProjectPolicySubject = {
  id: "proj-pub",
  authorId: "u-author",
  visibility: "PUBLIC",
  status: "OPEN",
};

describe("toggleProjectVote service", () => {
  it("requires an authenticated account (401) and verified email (403)", async () => {
    const repo = makeInMemoryVoteRepo();

    const guestRes = await toggleProjectVote({ user: null, project: publicOpenProject, repo });
    assert.equal(guestRes.ok, false);
    if (!guestRes.ok) assert.equal(guestRes.statusCode, 401);

    const unverifiedRes = await toggleProjectVote({
      user: unverifiedUser,
      project: publicOpenProject,
      repo,
    });
    assert.equal(unverifiedRes.ok, false);
    if (!unverifiedRes.ok) assert.equal(unverifiedRes.statusCode, 403);
  });

  it("returns 404 to strangers probing PRIVATE projects, 403 to private authors, and 403 on closed projects", async () => {
    const repo = makeInMemoryVoteRepo();

    const strangerPrivRes = await toggleProjectVote({
      user: verifiedFreeUser,
      project: { ...publicOpenProject, visibility: "PRIVATE" },
      repo,
    });
    assert.equal(strangerPrivRes.ok, false);
    if (!strangerPrivRes.ok) assert.equal(strangerPrivRes.statusCode, 404);

    const authorPrivRes = await toggleProjectVote({
      user: { ...verifiedFreeUser, id: publicOpenProject.authorId },
      project: { ...publicOpenProject, visibility: "PRIVATE" },
      repo,
    });
    assert.equal(authorPrivRes.ok, false);
    if (!authorPrivRes.ok) assert.equal(authorPrivRes.statusCode, 403);

    const acceptedRes = await toggleProjectVote({
      user: verifiedFreeUser,
      project: { ...publicOpenProject, status: "ACCEPTED" },
      repo,
    });
    assert.equal(acceptedRes.ok, false);
    if (!acceptedRes.ok) assert.equal(acceptedRes.statusCode, 403);
  });

  it("enforces strictly 1 vote per account with clean toggle semantics", async () => {
    const repo = makeInMemoryVoteRepo();

    const first = await toggleProjectVote({ user: verifiedFreeUser, project: publicOpenProject, repo });
    assert.deepEqual(first, { ok: true, statusCode: 200, voted: true, voteCount: 1 });

    const second = await toggleProjectVote({ user: secondUser, project: publicOpenProject, repo });
    assert.deepEqual(second, { ok: true, statusCode: 200, voted: true, voteCount: 2 });

    // Toggling again removes the first user's vote rather than double-counting
    const unvote = await toggleProjectVote({ user: verifiedFreeUser, project: publicOpenProject, repo });
    assert.deepEqual(unvote, { ok: true, statusCode: 200, voted: false, voteCount: 1 });
  });
});
