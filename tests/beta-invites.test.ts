import assert from "node:assert/strict";
import { test } from "node:test";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import {
  createProjectInvite,
  listProjectInvites,
  revokeProjectInvite,
  type InviteProjectSubject,
  type ProjectInviteRecord,
  type ProjectInviteRepository,
} from "../src/lib/invites-service.ts";

const publicConfig = loadConfig({ PLATFORM_MODE: "hosted" });
const betaConfig = loadConfig({
  REQCORE_ACCESS_MODE: "restricted-beta",
  BETA_ALLOWED_EMAILS: "owner@cohort.invalid,member@cohort.invalid",
});

const now = new Date("2026-12-19T12:00:00Z");
const owner: EntitlementUser = {
  id: "test-owner",
  email: "owner@cohort.invalid",
  emailVerified: now,
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
};
const project: InviteProjectSubject = {
  id: "test-private-project",
  slug: "test-private-project",
  authorId: owner.id,
  visibility: "PRIVATE",
  status: "OPEN",
};

function makeRepo() {
  const records = new Map<string, ProjectInviteRecord>();
  const lookedUpEmails: string[] = [];
  const repo: ProjectInviteRepository = {
    async findUserIdByEmail(email) {
      lookedUpEmails.push(email);
      return null;
    },
    async listInvites() {
      return [...records.values()];
    },
    async createInvite(data) {
      const record = {
        ...data,
        id: `test-invite-${records.size + 1}`,
        createdAt: now,
        revokedAt: null,
      };
      records.set(record.id, record);
      return record;
    },
    async findInviteById(inviteId) {
      return records.get(inviteId) ?? null;
    },
    async revokeInvite(inviteId, revokedAt) {
      const record = records.get(inviteId);
      assert.ok(record);
      const revoked = { ...record, revokedAt };
      records.set(inviteId, revoked);
      return revoked;
    },
  };
  return { repo, records, lookedUpEmails };
}

test("restricted beta requires a targeted invite to an exact cohort email", async () => {
  const { repo, records, lookedUpEmails } = makeRepo();
  const params = { user: owner, project, config: betaConfig, repo, now };

  for (const rawBody of [{}, { email: "other@cohort.invalid" }]) {
    const denied = await createProjectInvite({ ...params, rawBody });
    assert.equal(denied.ok, false);
    if (!denied.ok) assert.equal(denied.statusCode, 400);
  }
  assert.equal(records.size, 0);
  assert.deepEqual(lookedUpEmails, []);

  const created = await createProjectInvite({
    ...params,
    rawBody: { email: " MEMBER@COHORT.INVALID ", expiresInDays: 1 },
  });
  assert.ok(created.ok);
  assert.equal(created.invite.email, "member@cohort.invalid");
  assert.equal(created.sharePath, "/projects/test-private-project");
  assert.equal(created.invite.expiresAt?.toISOString(), "2026-12-20T12:00:00.000Z");
  assert.deepEqual(lookedUpEmails, ["member@cohort.invalid"]);
});

test("restricted beta owners can list and revoke older untargeted links", async () => {
  const { repo } = makeRepo();
  const params = { user: owner, project, repo, now };
  const created = await createProjectInvite({ ...params, rawBody: {}, config: publicConfig });
  assert.ok(created.ok);
  assert.equal(created.invite.email, null);

  const listed = await listProjectInvites({ ...params, config: betaConfig });
  assert.ok(listed.ok);
  assert.equal(listed.invites[0]?.id, created.invite.id);

  const revoked = await revokeProjectInvite({
    ...params,
    config: betaConfig,
    inviteId: created.invite.id,
  });
  assert.ok(revoked.ok);
  assert.deepEqual(revoked.invite.revokedAt, now);
});

test("an out-of-cohort admin cannot use invite creation to check recipient eligibility", async () => {
  const { repo, lookedUpEmails } = makeRepo();
  const user = { ...owner, role: "ADMIN" as const, email: "other@cohort.invalid" };
  const params = { user, project, config: betaConfig, repo, now };

  for (const email of ["member@cohort.invalid", "other@cohort.invalid"]) {
    const denied = await createProjectInvite({ ...params, rawBody: { email } });
    assert.equal(denied.statusCode, 401);
  }
  assert.deepEqual(lookedUpEmails, []);
});
