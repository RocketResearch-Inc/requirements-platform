// Isolated native Node 22+ and PostgreSQL fixture only. No external database argument.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { withLocalPostgres } from "./qualify-local-postgres.mjs";

async function main() {
  const [flag, bin, ...extra] = process.argv.slice(2);
  assert(flag === "--pg-bin" && bin && !extra.length);
  assert.equal(process.cwd(), resolve(fileURLToPath(new URL("..", import.meta.url))));
  assert(!Object.keys(process.env).some(k => /^(PG|DATABASE|PRISMA|AUTH_|REQCORE_|NEXTAUTH|DIRECT_URL)/.test(k)));
  for (const name of [".env", ".env.local", "prisma/.env"]) assert(!existsSync(name));
  await withLocalPostgres(bin, async ({ first, socket, port, role, root }) => {
    const { BETA_TERMS_VERSION } = await import("../src/lib/beta-terms.ts");
    process.env.DATABASE_URL = "postgresql://" + role + "@localhost:" + port + "/postgres?host=" +
      encodeURIComponent(socket) + "&connection_limit=3&connect_timeout=3&pool_timeout=4";
    process.env.AUTH_SECRET = "synthetic-only-".repeat(3);
    process.env.REQCORE_APPROVED_BETA_TERMS_VERSION = BETA_TERMS_VERSION;
    const { db } = await import("../src/lib/db.ts");
    try {
      const [identity] = await db.$queryRaw`SELECT current_setting('data_directory') AS dir,
        current_setting('unix_socket_directories') AS socket, current_setting('listen_addresses') AS listeners,
        current_user::text AS role, inet_server_addr() IS NULL AS local`;
      assert.deepEqual(identity, { dir: root + "/data", socket, listeners: "", role, local: true });
      const { issueInvitation, useInvitation, retireInvitation, listOwnedShares } = await import("../src/lib/pending-invitations.ts");
      const { registerInviteRecipient, registerProviderUser } = await import("../src/lib/invitation-identity.ts");
      const { canAccessProject } = await import("../src/lib/entitlements.ts");
      const { loadConfig } = await import("../src/lib/config.ts");
      const config = loadConfig({ PLATFORM_MODE: "hosted", REQCORE_ACCESS_MODE: "self-enroll-beta" });
      const owner = { id: "owner", email: "owner@example.invalid" };
      const recipient = { id: "recipient", email: "recipient@example.invalid" };
      const stranger = { id: "stranger", email: "stranger@example.invalid" };
      async function add(person) {
        await db.user.create({ data: { ...person, emailVerified: new Date() } });
        await db.account.create({ data: { userId: person.id, type: "oauth", provider: "google", providerAccountId: person.id } });
        await db.betaEnrollment.create({ data: { userId: person.id, rulesVersion: BETA_TERMS_VERSION } });
      }
      await add(owner);
      const project = await db.project.create({ data: { id: "project", slug: "fixture", title: "fixture", description: "test",
        deliverable: "test", authorId: owner.id, visibility: "PRIVATE" } });
      const issue = () => issueInvitation(owner, project.id, { email: recipient.email, delivery: "code" });
      // Issuance must not wait on expired rows locked by a different project's transaction.
      await db.project.create({ data: { id: "other", slug: "other", title: "other", description: "test",
        deliverable: "test", authorId: owner.id, visibility: "PRIVATE" } });
      const stale = await issueInvitation(owner, "other", { email: recipient.email, delivery: "code" });
      assert(stale);
      await first.run(`UPDATE "PendingProjectInvite" SET "createdAt"=now()-interval '4 hours',
        "claimUntil"=now()-interval '1 hour' WHERE "projectId"='other';`);
      await first.run(`BEGIN; SELECT id FROM "PendingProjectInvite" WHERE "projectId"='other' FOR UPDATE;`);
      try {
        assert(await issue());
        assert.equal(await db.pendingProjectInvite.count({ where: { id: stale.id } }), 1);
      } finally {
        await first.run("ROLLBACK;");
      }
      const before = await issue();
      assert.equal(await db.pendingProjectInvite.count({ where: { id: stale.id } }), 0);
      assert(before);
      assert.equal(await db.projectInvite.count(), 0);
      // Force failure inside the real transaction after the callback. No row or
      // binding may survive, and only the invitation path may bind a recipient.
      const forged = { email: recipient.email, id: owner.id, emailVerified: new Date(), role: "ADMIN",
        accountTier: "OFFICIAL", payoutsEnabled: true, showProBadge: false, passwordHash: "discard" };
      for (const create of [registerProviderUser, registerInviteRecipient]) {
        const abort = new Error("fixture rollback");
        const rollback = {
          $transaction: (fn, opts) => db.$transaction(async tx => {
            const user = await fn(tx);
            assert.notEqual(user.id, owner.id);
            assert.equal(user.emailVerified, null);
            assert.equal(user.role, "USER");
            assert.equal(user.accountTier, "FREE");
            assert.equal(user.payoutsEnabled, false);
            assert.equal(user.showProBadge, true);
            assert.equal((await tx.user.findUniqueOrThrow({ where: {id: user.id} })).passwordHash, null);
            const binding = await tx.pendingInviteRecipient.findUnique({ where: {inviteId: before.id} });
            assert.equal(binding?.userId, create === registerInviteRecipient ? user.id : undefined);
            throw abort;
          }, opts),
        };
        await assert.rejects(create(rollback, forged), error => error === abort);
        assert.equal(await db.user.count({ where: {email: recipient.email} }), 0);
        assert.equal(await db.pendingInviteRecipient.count({ where: {inviteId: before.id} }), 0);
      }
      // A code sent before signup binds exactly once, even before verification.
      const registered = await registerInviteRecipient(db, {email:recipient.email});
      assert.equal(registered.emailVerified,null);
      assert.equal(await useInvitation(registered, before.code, "inspect"), null);
      const complete = async (account) => {
        await db.user.update({ where:{id:account.id}, data:{emailVerified:new Date()} });
        await db.account.create({ data:{userId:account.id,type:"oauth",provider:"google",providerAccountId:account.id} });
        await db.betaEnrollment.create({data:{userId:account.id,rulesVersion:BETA_TERMS_VERSION}});
      };
      await complete(registered);
      assert.equal((await useInvitation(registered,before.code,"inspect"))?.id,before.id);
      await db.user.delete({where:{id:registered.id}});
      const replacement = await registerInviteRecipient(db,{email:recipient.email});
      await complete(replacement);
      assert.equal(await useInvitation(replacement,before.code,"accept",before.id),null);
      await db.user.delete({where:{id:replacement.id}});
      await add(recipient);
      await add(stranger);
      const item = await issue();
      assert(item && item.retired.includes(before.id));
      assert.equal(await useInvitation(recipient, before.code, "inspect"), null);
      assert.equal(await useInvitation(stranger, item.code, "inspect"), null);
      await add({ id: "ambiguous", email: recipient.email.toUpperCase() });
      assert.equal(await useInvitation(recipient, item.code, "inspect"), null);
      await db.user.delete({ where: { id: "ambiguous" } });
      const info = await useInvitation(recipient, item.code, "inspect");
      assert.equal(info?.id, item.id);
      assert.equal(info?.accessDays, 14);
      assert(!("slug" in info));
      assert.equal(await listOwnedShares(stranger, project.slug), null);
      const listed = await listOwnedShares(owner, project.slug);
      assert.equal(listed.pending.length, 1);
      assert(!("codeHash" in listed.pending[0]) && !("addressTag" in listed.pending[0]));
      assert.equal(await useInvitation(recipient, item.code, "accept", "wrong"), null);
      assert.equal(await db.projectInvite.count(), 0);
      const accept = entry => useInvitation(recipient, entry.code, "accept", entry.id);
      const results = await Promise.all([accept(item), accept(item)]);
      assert.equal(results.filter(r => r?.accepted).length, 1);
      assert.equal(await accept(item), null);
      const allowed = async actor => canAccessProject({ ...actor, emailVerified: new Date(), role: "USER" },
        project, config, { invites: await db.projectInvite.findMany() });
      assert.equal(results.find(r => r?.accepted)?.slug, project.slug);
      assert(await allowed(recipient));
      assert(!await allowed(stranger));
      assert(!await retireInvitation(stranger, project.id, item.id));
      assert(await retireInvitation(owner, project.id, item.id));
      assert(!await allowed(recipient));
      const race = await issue();
      assert(race);
      await Promise.all([accept(race), retireInvitation(owner, project.id, race.id)]);
      assert(!await allowed(recipient));
      const expiring = await issue();
      assert(expiring);
      await first.run(`UPDATE "PendingProjectInvite" SET "createdAt"=now()-interval '4 hours',"claimUntil"=now()-interval '1 hour';`);
      assert.equal(await accept(expiring), null);
      const granted = await issue();
      assert(granted && (await accept(granted))?.accepted);
      const pendingAtDelete = await issue();
      assert(pendingAtDelete);
      await db.user.delete({ where: { id: recipient.id } });
      const next = { ...recipient, id: "replacement" };
      await add(next);
      assert.equal(await useInvitation(next,pendingAtDelete.code,"accept",pendingAtDelete.id),null);
      assert(!await allowed(next));
      assert.equal(await db.projectInvite.count({ where: { revokedAt: null } }), 0);
      assert.equal(await db.projectInvite.count({ where: { email: recipient.email } }), 0);
      const rebound = await issue();
      assert(rebound && (await useInvitation(next, rebound.code, "accept", rebound.id))?.accepted);
      assert(await allowed(next));
      const pendingAtChange = await issue();
      assert(pendingAtChange);
      await db.session.create({data:{userId:next.id,sessionToken:"synthetic-session",expires:new Date(Date.now()+60000)}});
      const changed = await db.user.update({where:{id:next.id},data:{email:"changed@example.invalid",emailVerified:new Date()}});
      // Check persisted state, including the AFTER UPDATE grant guard.
      assert.equal(changed.emailVerified,null);
      assert.equal(await db.session.count({where:{userId:next.id}}),0);
      assert.equal(await db.betaEnrollment.count({where:{userId:next.id}}),0);
      assert(!await allowed(next));
      await db.user.update({where:{id:next.id},data:{email:next.email}});
      await db.user.update({where:{id:next.id},data:{emailVerified:new Date()}});
      await db.betaEnrollment.create({data:{userId:next.id,rulesVersion:BETA_TERMS_VERSION}});
      assert.equal(await useInvitation(next,pendingAtChange.code,"inspect"),null);
      const blocked=await issue();
      assert(blocked);
      await db.betaRemoval.create({data:{userId:next.id,requestedAt:new Date()}});
      assert.equal((await db.pendingInviteRecipient.findUniqueOrThrow({where:{inviteId:blocked.id}})).userId,null);
      assert.equal(await useInvitation(next,blocked.code,"accept",blocked.id),null);
      assert.equal(await db.pendingProjectInvite.count(), 1);
      await first.run(`INSERT INTO "BetaRemoval" ("userId","requestedAt") VALUES ('owner',now());`);
      assert.equal(await issue(), null);
      assert.equal(await db.pendingProjectInvite.count(), 0);
      assert(!await allowed(next));
    } finally {
      await db.$disconnect();
      delete process.env.DATABASE_URL;
      delete process.env.AUTH_SECRET;
      delete process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
    }
  });
  console.log("PASS synthetic invitation lifecycle through Prisma");
}

main().catch(() => {
  console.error("FAIL synthetic invitation lifecycle. Inspect the isolated fixture without exposing codes.");
  process.exitCode = 1;
});
