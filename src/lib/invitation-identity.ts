import type { Prisma, PrismaClient } from "@prisma/client";
import { invitationAddressTag } from "./invitation-proof.ts";

// Serialize issue and first registration even when a User row does not
// exist yet. The next READ COMMITTED statement gets a fresh snapshot.
export async function lockInviteAddress(tx: Prisma.TransactionClient, tag: string) {
  await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${tag}::text, 19))`;
}

export async function registerInviteRecipient(
  client: PrismaClient, data: { email: string; name?: string | null; image?: string | null },
) {
  const tag = invitationAddressTag(data.email, process.env.AUTH_SECRET);
  return client.$transaction(async tx => {
    await lockInviteAddress(tx, tag);
    // A newly linked account must still pass provider verification and enrollment.
    const user = await tx.user.create({ data: {
      email: data.email, name: data.name, image: data.image, emailVerified: null,
    } });
    await tx.$executeRaw`
      INSERT INTO "PendingInviteRecipient" ("inviteId","userId")
      SELECT id,${user.id} FROM "PendingProjectInvite"
      WHERE "addressTag"=${tag} AND "claimUntil">clock_timestamp()
      ORDER BY id FOR KEY SHARE
      ON CONFLICT ("inviteId") DO NOTHING`;
    return user;
  }, { isolationLevel: "ReadCommitted", maxWait: 2000, timeout: 5000 });
}
