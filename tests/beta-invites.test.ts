import { invitationAddressTag, invitationDigest, readInvitationBody } from "../src/lib/invitation-proof.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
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

test("self-enrollment supports direct email/username grants while enforcing verified email and expiry", async () => {
  const config = loadConfig({ PLATFORM_MODE: "hosted", REQCORE_ACCESS_MODE: "self-enroll-beta" });
  const { repo, records } = makeRepo();
  const email = "returning@example.invalid";
  const created = await createProjectInvite({ user: owner, project, config, repo, now, rawBody: { email } });
  assert.equal(created.ok, true);
  assert.equal(records.size, 1);
  if (created.ok) {
    assert.equal(created.sharePath, "/projects/test-private-project");
  }
  const original = { ...owner, id: "first", email };
  const grant = { token: "test", email, invitedUserId: "first", expiresAt: new Date(now.getTime() + 86400000), revokedAt: null };
  assert.equal(canAccessProject(original, project, config, { invites: [grant], now }), true);
  assert.equal(canAccessProject(original, project, config, { invites: [grant], now: grant.expiresAt }), false);
  assert.equal(canAccessProject(original, project, config, { invites: [{ ...grant, revokedAt: now }], now }), false);
  // Mismatched invitedUserId is denied even with same email; pending email-only grant works once verified.
  assert.equal(canAccessProject({ ...original, id: "replacement" }, project, config, { invites: [grant], now }), false);
  assert.equal(canAccessProject({ ...original, id: "new-user" }, project, config, { invites: [{ ...grant, invitedUserId: null }], now }), true);
  assert.equal(canAccessProject({ ...original, id: "new-user", emailVerified: null }, project, config, { invites: [{ ...grant, invitedUserId: null }], now }), false);
});

test("invitation tags preserve aliases, normalize case and expire on key change", () => {
  const key = "x".repeat(32);
  const tag = invitationAddressTag("person@example.invalid", key);
  assert.equal(invitationAddressTag(" PERSON@EXAMPLE.INVALID ", key), tag);
  assert.notEqual(invitationAddressTag("person+alias@example.invalid", key), tag);
  assert.notEqual(invitationAddressTag("person@example.invalid", "y".repeat(32)), tag);
  assert.throws(() => invitationAddressTag("person@example.invalid", undefined));
  for (const code of [null, {}, "", "x".repeat(42), "x".repeat(44), "/".repeat(43)]) {
    assert.equal(invitationDigest(code), null);
  }
  assert.match(invitationDigest("x".repeat(43))!, /^[0-9a-f]{64}$/);
});

test("invite request bodies are bounded JSON objects", async () => {
  const read = (body: string, type = "application/json") => readInvitationBody(
    new Request("https://fixture.invalid/", { method: "POST", headers: { "Content-Type": type }, body }));
  assert.deepEqual(await read('{"action":"inspect"}'), { action: "inspect" });
  assert.equal(await read("{}", "text/plain"), null);
  for (const input of ["", "null", "[]", "{", JSON.stringify({ text: "é".repeat(1024) })]) {
    assert.equal(await read(input), null);
  }
});

test("recipient history is not reused for client keys or membership disclosures", async () => {
  const {readFileSync} = await import("node:fs");
  const page = readFileSync(new URL("../src/app/projects/[slug]/page.tsx", import.meta.url),"utf8");
  assert.match(page, /visibleInvites = project\?\.invites\.filter.*createdById === user\?\.id/);
  assert.match(page, /key=\{visibleInvites\.map/);
  assert.doesNotMatch(page, /key=\{.*project\.invites/);
  assert.match(page, /visibleInvites\.map/);
  const migration = readFileSync(new URL("../prisma/migrations/20261221223000_recipient_lifecycle/migration.sql",import.meta.url),"utf8");
  assert.match(migration, /REFERENCES "User"\(id\) ON DELETE SET NULL/);
  assert.match(migration, /INSERT INTO "PendingInviteRecipient" \("inviteId"\) SELECT id FROM "PendingProjectInvite"/);
  assert.match(migration, /NEW\."emailVerified" := NULL/);
  assert.match(migration, /DELETE FROM "Session"/);
  assert.match(migration, /DELETE FROM "BetaEnrollment"/);
});
