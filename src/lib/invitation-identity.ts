import type { Prisma, PrismaClient, User } from "@prisma/client";
import { invitationAddressTag } from "./invitation-proof.ts";

// Serialize issue and first registration even when a User row does not
// exist yet. The next READ COMMITTED statement gets a fresh snapshot.
export async function lockInviteAddress(tx: Prisma.TransactionClient, tag: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tag}::text, 19))`;
}

type Profile = { email: string; name?: string | null; image?: string | null };
type Registered = Pick<User, "id" | "email" | "emailVerified" | "name" | "image" |
  "role" | "accountTier" | "payoutsEnabled" | "showProBadge">;

export function registerInviteRecipient(client: PrismaClient, data: Profile) {
  return register(client, data, true);
}

export function registerProviderUser(client: PrismaClient, data: Profile) {
  return register(client, data, false);
}

async function register(client: PrismaClient, data: Profile, bindInvitations: boolean) {
  const { email, name = null, image = null } = data;
  if (typeof email !== "string" || !email.trim() ||
      (name !== null && typeof name !== "string") || (image !== null && typeof image !== "string")) {
    throw new Error("Invalid registration profile");
  }
  const tag = bindInvitations ? invitationAddressTag(email, process.env.AUTH_SECRET) : null;
  return client.$transaction(async tx => {
    if (tag !== null) await lockInviteAddress(tx, tag);
    // Prisma can expand literal defaults into writes outside the registration
    // role's grants. Only bind profile values. Verification remains a later step.
    const rows = await tx.$queryRaw<Registered[]>`
      INSERT INTO "User" ("id", "email", "emailVerified", "name", "image", "createdAt", "updatedAt")
      VALUES (pg_catalog.gen_random_uuid()::text, ${email}, NULL, ${name}, ${image},
              statement_timestamp() AT TIME ZONE 'UTC', statement_timestamp() AT TIME ZONE 'UTC')
      RETURNING "id", "email", "emailVerified", "name", "image", "role"::text AS "role",
                "accountTier"::text AS "accountTier", "payoutsEnabled", "showProBadge"`;
    const [user] = rows;
    if (rows.length !== 1 || !user?.id || user.email !== email || user.emailVerified !== null ||
        user.role !== "USER" || user.accountTier !== "FREE" ||
        user.payoutsEnabled !== false || user.showProBadge !== true) {
      throw new Error("Unexpected registration defaults");
    }
    if (tag === null) return user;
    await tx.$executeRaw`
      INSERT INTO "PendingInviteRecipient" ("inviteId","userId")
      SELECT id,${user.id} FROM "PendingProjectInvite"
      WHERE "addressTag"=${tag} AND "claimUntil">clock_timestamp()
      ORDER BY id FOR KEY SHARE
      ON CONFLICT ("inviteId") DO NOTHING`;
    return user;
  }, { isolationLevel: "ReadCommitted", maxWait: 2000, timeout: 5000 });
}
