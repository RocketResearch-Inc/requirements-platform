import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/lib/config.ts";
import { canAccessProject, type EntitlementUser } from "../src/lib/entitlements.ts";
import {
  createProjectInvite,
  listProjectInvites,
  revokeProjectInvite,
  type InviteProjectSubject,
  type ProjectInviteRecord,
  type ProjectInviteRepository,
} from "../src/lib/invites-service.ts";

function makeInMemoryInviteRepo(knownEmails: Record<string, string> = {}) {
  const invites = new Map<string, ProjectInviteRecord>();
  let seq = 1;

  const repo: ProjectInviteRepository = {
    async findUserIdByEmail(email) {
      return knownEmails[email.toLowerCase()] ?? null;
    },
    async listInvites(projectId) {
      return [...invites.values()].filter((i) => i.projectId === projectId);
    },
    async createInvite(data) {
      const record: ProjectInviteRecord = {
        id: `inv_${seq++}`,
        ...data,
        revokedAt: null,
        createdAt: new Date("2026-12-19T12:00:00Z"),
      };
      invites.set(record.id, record);
      return record;
    },
    async findInviteById(inviteId) {
      return invites.get(inviteId) ?? null;
    },
    async revokeInvite(inviteId, revokedAt) {
      const existing = invites.get(inviteId);
      if (!existing) throw new Error("not found");
      const updated: ProjectInviteRecord = { ...existing, revokedAt };
      invites.set(inviteId, updated);
      return updated;
    },
  };

  return { repo, invites };
}

const hostedConfig = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "mock" });

const freeAuthor: EntitlementUser = {
  id: "u-free-author",
  email: "jordan@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const collaborator: EntitlementUser = {
  id: "u-collab",
  email: "collab@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const outsider: EntitlementUser = {
  id: "u-outsider",
  email: "outsider@example.com",
  emailVerified: new Date(),
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};

const privateProject: InviteProjectSubject = {
  id: "proj-priv-1",
  slug: "internal-runbook-search",
  authorId: freeAuthor.id,
  visibility: "PRIVATE",
  status: "OPEN",
};

describe("private project invites service", () => {
  it("allows a Free account author to create, list, share, and revoke private invites", async () => {
    const { repo } = makeInMemoryInviteRepo({ "collab@example.com": collaborator.id });
    const now = new Date("2026-12-19T12:00:00Z");

    const created = await createProjectInvite({
      user: freeAuthor,
      project: privateProject,
      rawBody: { email: "collab@example.com", expiresInDays: 7 },
      repo,
      now,
    });

    assert.equal(created.ok, true);
    if (!created.ok) return;

    assert.equal(created.invite.email, "collab@example.com");
    assert.equal(created.invite.invitedUserId, collaborator.id);
    assert.ok(created.invite.token.length >= 40); // 256-bit base64url token
    assert.ok(created.sharePath.startsWith("/projects/internal-runbook-search?invite="));

    // Collaborator can access the private project directly; outsider needs the valid token
    const listed = await listProjectInvites({ user: freeAuthor, project: privateProject, repo });
    assert.equal(listed.ok, true);
    if (!listed.ok) return;

    assert.equal(
      canAccessProject(collaborator, privateProject, hostedConfig, { invites: listed.invites, now }),
      true,
    );
    // Outsider cannot use a token belonging to an email-targeted invite
    assert.equal(
      canAccessProject(outsider, privateProject, hostedConfig, {
        invites: listed.invites,
        inviteToken: created.invite.token,
        now,
      }),
      false,
    );

    // An untargeted shareable link grants access to outsider until revoked
    const shareLink = await createProjectInvite({
      user: freeAuthor,
      project: privateProject,
      rawBody: { expiresInDays: 7 },
      repo,
      now,
    });
    assert.equal(shareLink.ok, true);
    if (!shareLink.ok) return;

    const listedWithLink = await listProjectInvites({ user: freeAuthor, project: privateProject, repo });
    assert.equal(listedWithLink.ok, true);
    if (!listedWithLink.ok) return;

    assert.equal(
      canAccessProject(outsider, privateProject, hostedConfig, {
        invites: listedWithLink.invites,
        inviteToken: shareLink.invite.token,
        now,
      }),
      true,
    );

    // Revoking immediately cuts off both direct invite and share link access
    const revoked = await revokeProjectInvite({
      user: freeAuthor,
      project: privateProject,
      inviteId: created.invite.id,
      repo,
      now: new Date("2026-12-19T13:00:00Z"),
    });
    const revokedLink = await revokeProjectInvite({
      user: freeAuthor,
      project: privateProject,
      inviteId: shareLink.invite.id,
      repo,
      now: new Date("2026-12-19T13:00:00Z"),
    });
    assert.equal(revoked.ok && revokedLink.ok, true);
    if (!revoked.ok || !revokedLink.ok) return;
    assert.ok(revoked.invite.revokedAt);

    const listedAfter = await listProjectInvites({ user: freeAuthor, project: privateProject, repo });
    assert.equal(listedAfter.ok, true);
    if (!listedAfter.ok) return;

    assert.equal(
      canAccessProject(collaborator, privateProject, hostedConfig, {
        invites: listedAfter.invites,
        now: new Date("2026-12-19T13:05:00Z"),
      }),
      false,
    );
    assert.equal(
      canAccessProject(outsider, privateProject, hostedConfig, {
        invites: listedAfter.invites,
        inviteToken: shareLink.invite.token,
        now: new Date("2026-12-19T13:05:00Z"),
      }),
      false,
    );
  });

  it("returns 404 (not 403) to unauthorized strangers on PRIVATE projects and blocks invites on PUBLIC projects", async () => {
    const { repo } = makeInMemoryInviteRepo();

    const nonAuthor = await createProjectInvite({
      user: outsider,
      project: privateProject,
      rawBody: {},
      repo,
    });
    assert.equal(nonAuthor.ok, false);
    if (!nonAuthor.ok) assert.equal(nonAuthor.statusCode, 404);

    const publicProj = await createProjectInvite({
      user: freeAuthor,
      project: { ...privateProject, visibility: "PUBLIC" },
      rawBody: {},
      repo,
    });
    assert.equal(publicProj.ok, false);
    if (!publicProj.ok) assert.equal(publicProj.statusCode, 400);
  });
});
