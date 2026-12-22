import type { Prisma } from "@prisma/client";
import { lockInviteAddress } from "./invitation-identity.ts";
import { randomUUID } from "node:crypto";
import { db } from "./db.ts";
import { betaEnrollmentVersion } from "./beta-access.ts";
import { generateInviteToken } from "./invites-service.ts";
import { invitationAddressTag, invitationDigest } from "./invitation-proof.ts";
import { validateCreateInviteInput } from "./validation.ts";

type Tx = Prisma.TransactionClient;
type Actor = { id: string; email: string };
const options = { isolationLevel: "ReadCommitted" as const, maxWait: 2000, timeout: 5000 };

async function lockProject(tx: Tx, id: string, owner: string, requirePrivate = true) {
  const [row] = await tx.$queryRaw<Array<{ authorId: string; visibility: string }>>`
    SELECT "authorId",visibility::text AS visibility FROM "Project" WHERE id=${id} FOR NO KEY UPDATE
  `;
  return row && row.authorId === owner && (!requirePrivate || row.visibility === "PRIVATE");
}

// Project first, then stable member order. A statement after each lock wait sees
// committed removals. The authenticated session is checked separately in the route.
async function member(tx: Tx, id: string, version: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM reqcore_lock_beta_removal(${id}::text)`;
  const [user] = await tx.$queryRaw<Array<{ email: string }>>`
    SELECT u.email FROM "User" u WHERE u.id=${id} AND u."emailVerified" IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM "User" other WHERE other.id<>u.id AND lower(trim(other.email))=lower(trim(u.email)))
    AND EXISTS (SELECT 1 FROM "Account" a WHERE a."userId"=u.id AND a.provider='google')
    AND EXISTS (SELECT 1 FROM "BetaEnrollment" b WHERE b."userId"=u.id AND b."rulesVersion"=${version})
    AND NOT EXISTS (SELECT 1 FROM "BetaRemoval" r WHERE r."userId"=u.id)
    FOR SHARE OF u
  `;
  return user?.email.trim().toLowerCase();
}

export async function issueInvitation(owner: Actor, projectId: string, input: Record<string, unknown>) {
  const version = betaEnrollmentVersion({ selfEnrollBeta: true });
  const parsed = validateCreateInviteInput(input);
  if (!version || !parsed.ok || !parsed.data.email || input.delivery !== "code") return null;
  const email = parsed.data.email;
  if (email === owner.email.trim().toLowerCase()) return null;
  const days = parsed.data.expiresInDays ?? 14;
  const addressTag = invitationAddressTag(email, process.env.AUTH_SECRET);
  const code = generateInviteToken();
  const codeHash = invitationDigest(code)!;
  return db.$transaction(async tx => {
    if (!await lockProject(tx, projectId, owner.id)) return null;
    // The response and issuer listing never disclose recipient membership.
    await lockInviteAddress(tx, addressTag);
    const recipients = await tx.$queryRaw<Array<{id: string}>>`
      SELECT id FROM "User" WHERE lower(trim(email))=lower(trim(${email}::text))
      ORDER BY id LIMIT 2 FOR SHARE
    `;
    // Match the lock ordering used for acceptance. If removal already
    // began, the following statement observes its committed marker.
    const ids = recipients.length === 1 ? [owner.id, recipients[0].id].sort() : [owner.id];
    for (const id of ids) {
      await tx.$queryRaw`SELECT 1 AS locked FROM reqcore_lock_beta_removal(${id}::text)`;
    }
    if (await member(tx, owner.id, version) !== owner.email.trim().toLowerCase()) return null;
    const retired = await tx.$queryRaw<Array<{ id: string }>>`
      DELETE FROM "PendingProjectInvite" WHERE "projectId"=${projectId}
      AND ("addressTag"=${addressTag} OR "claimUntil" <= clock_timestamp()) RETURNING id
    `;
    // Bounded opportunistic cleanup. A separate retention sweep is still
    // needed during periods with no invitation activity.
    await tx.$executeRaw`DELETE FROM "PendingProjectInvite" WHERE id IN (
      SELECT id FROM "PendingProjectInvite" WHERE "claimUntil"<=clock_timestamp()
      ORDER BY "claimUntil",id LIMIT 50 FOR UPDATE SKIP LOCKED
    )`;
    const id = "claim-" + randomUUID();
    const [pending] = await tx.$queryRaw<Array<{ createdAt: Date; claimUntil: Date }>>`
      INSERT INTO "PendingProjectInvite" (id,"projectId","createdById","addressTag","codeHash","accessDays","claimUntil")
      VALUES (${id},${projectId},${owner.id},${addressTag},${codeHash},${days}::integer,now()+interval '72 hours')
      RETURNING "createdAt","claimUntil"
    `;
    if (recipients.length) {
      // Bind once. Ambiguous or removed identities are permanently ineligible.
      const recipient = recipients.length === 1 ? recipients[0].id : null;
      await tx.$executeRaw`INSERT INTO "PendingInviteRecipient" ("inviteId","userId")
        VALUES (${id}, CASE WHEN EXISTS (SELECT 1 FROM "BetaRemoval" WHERE "userId"=${recipient}::text)
          THEN NULL ELSE ${recipient}::text END)`;
    }
    return { code, id, ...pending, accessDays: days, retired: retired.map(row => row.id) };
  }, options);
}

export async function useInvitation(actor: Actor, code: unknown, action: unknown, expectedId: unknown) {
  const hash = invitationDigest(code);
  const version = betaEnrollmentVersion({ selfEnrollBeta: true });
  if (!hash || !version || (action !== "inspect" && action !== "accept")) return null;
  const tag = invitationAddressTag(actor.email, process.env.AUTH_SECRET);
  return db.$transaction(async tx => {
    const item = await tx.pendingProjectInvite.findUnique({ where: { codeHash: hash } });
    if (!item || item.addressTag !== tag || item.createdById === actor.id) return null;
    if (!await lockProject(tx, item.projectId, item.createdById)) return null;
    for (const id of [actor.id, item.createdById].sort()) {
      const email = await member(tx, id, version);
      if (!email || (id === actor.id && email !== actor.email.trim().toLowerCase())) return null;
    }
    // The project lock serializes issue, cancel and claim. The consuming
    // DELETE below is the final authority if an expiry sweep intervenes.
    const [valid] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "PendingProjectInvite" WHERE id=${item.id} AND "codeHash"=${hash}
        AND "addressTag"=${tag} AND "claimUntil">clock_timestamp()
        AND EXISTS (SELECT 1 FROM "PendingInviteRecipient" WHERE "inviteId"=${item.id} AND "userId"=${actor.id})
    `;
    if (!valid) return null;
    if (action === "inspect") {
      const inviter = await tx.user.findUniqueOrThrow({ where: { id: item.createdById }, select: { username: true, name: true } });
      return { id: item.id, inviter: inviter.username || inviter.name || "A member",
        accessDays: item.accessDays, claimUntil: item.claimUntil };
    }
    if (expectedId !== item.id) return null;
    const [consumed] = await tx.$queryRaw<Array<{ expiresAt: Date }>>`
      DELETE FROM "PendingProjectInvite" WHERE id=${item.id} AND "claimUntil">clock_timestamp()
      RETURNING (clock_timestamp() AT TIME ZONE 'UTC') + "accessDays" * interval '24 hours' AS "expiresAt"
    `;
    if (!consumed) return null;
    // Supersede previous code grants only. Leave separately issued legacy rights intact.
    await tx.$executeRaw`UPDATE "ProjectInvite" SET "revokedAt"=clock_timestamp() AT TIME ZONE 'UTC'
      WHERE "projectId"=${item.projectId} AND "invitedUserId"=${actor.id}
        AND id LIKE 'claim-%' AND "revokedAt" IS NULL`;
    const grant = await tx.projectInvite.create({ data: {
      id: item.id, projectId: item.projectId, createdById: item.createdById, invitedUserId: actor.id,
      email: actor.email.trim().toLowerCase(), token: generateInviteToken(), expiresAt: consumed.expiresAt,
    }, select: { expiresAt: true } });
    const { slug } = await tx.project.findUniqueOrThrow({ where: { id: item.projectId }, select: { slug: true } });
    return { accepted: true, expiresAt: grant.expiresAt, slug };
  }, options);
}

export async function retireInvitation(owner: Actor, projectId: string, id: string) {
  const version = betaEnrollmentVersion({ selfEnrollBeta: true });
  if (!version) return false;
  return db.$transaction(async tx => {
    if (!await lockProject(tx, projectId, owner.id, false)) return false;
    if (await member(tx, owner.id, version) !== owner.email.trim().toLowerCase()) return false;
    // The same identifier survives redemption. Either side of a race revokes it.
    const removed = await tx.pendingProjectInvite.deleteMany({ where: { id, projectId } });
    if (removed.count) return true;
    return (await tx.projectInvite.updateMany({ where: { id, projectId, revokedAt: null },
      data: { revokedAt: new Date() } })).count === 1 ||
      !!await tx.projectInvite.findFirst({ where: { id, projectId, revokedAt: { not: null } }, select: { id: true } });
  }, options);
}

export async function listOwnedShares(owner: Actor, slug: string) {
  const version = betaEnrollmentVersion({ selfEnrollBeta: true });
  if (!version) return null;
  return db.$transaction(async tx => {
    const [project] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "Project" WHERE slug=${slug} AND "authorId"=${owner.id} FOR NO KEY UPDATE
    `;
    if (!project || await member(tx, owner.id, version) !== owner.email.trim().toLowerCase()) return null;
    const scope = { projectId: project.id, createdById: owner.id };
    const grants = await tx.projectInvite.findMany({
      where: scope, orderBy: { createdAt: "desc" },
      select: { id: true, email: true, createdAt: true, expiresAt: true, revokedAt: true, invitedUserId: true },
    });
    const pending = await tx.pendingProjectInvite.findMany({
      where: { ...scope, claimUntil: { gt: new Date() } }, orderBy: { createdAt: "desc" },
      select: { id: true, createdAt: true, claimUntil: true, accessDays: true },
    });
    return { pending, invites: grants.map(({ invitedUserId, ...row }) => ({
      ...row, sharePath: "/account", unavailableInBeta: !row.email || !invitedUserId,
    })) };
  }, options);
}
