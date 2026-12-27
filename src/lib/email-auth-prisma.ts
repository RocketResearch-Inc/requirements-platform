import { randomBytes } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { EmailAuthRepository } from "./email-auth-service.ts";
import { lockInviteAddress } from "./invitation-identity.ts";
import { invitationAddressTag } from "./invitation-proof.ts";
import { generateDefaultUsernameBase } from "./profile-service.ts";

export function createPrismaEmailAuthRepo(prisma: PrismaClient): EmailAuthRepository {
  return {
    async findUserByEmail(email) {
      const user = await prisma.user.findUnique({
        where: { email },
        select: {
          id: true,
          email: true,
          name: true,
          passwordHash: true,
          emailVerified: true,
          betaRemoval: { select: { userId: true } },
        },
      });
      if (!user) return null;
      return {
        id: user.id,
        email: user.email,
        name: user.name,
        passwordHash: user.passwordHash,
        emailVerified: user.emailVerified,
        isBetaRemoved: Boolean(user.betaRemoval),
      };
    },

    async createUnverifiedEmailUser({ email, name, username, passwordHash, selfEnrollBeta }) {
      const tag = selfEnrollBeta ? invitationAddressTag(email, process.env.AUTH_SECRET) : null;
      const baseUsername = username?.trim() || generateDefaultUsernameBase(name, email);
      return prisma.$transaction(
        async (tx) => {
          if (tag !== null) {
            await lockInviteAddress(tx, tag);
          }
          let assignedUsername: string | null = baseUsername;
          const existingHandle = await tx.user.findUnique({
            where: { username: assignedUsername },
            select: { id: true },
          });
          if (existingHandle) {
            assignedUsername = `${baseUsername.slice(0, 24)}-${randomBytes(2).toString("hex")}`;
          }
          // Omit role and accountTier so PostgreSQL column defaults ("USER", "FREE")
          // apply under least-privilege runtime roles that deny INSERT on those columns.
          const created = await tx.user.create({
            data: {
              email,
              name,
              username: assignedUsername,
              passwordHash,
              emailVerified: null,
            },
            select: { id: true, email: true },
          });
          if (tag !== null) {
            await tx.$executeRaw`
              INSERT INTO "PendingInviteRecipient" ("inviteId","userId")
              SELECT id,${created.id} FROM "PendingProjectInvite"
              WHERE "addressTag"=${tag} AND "claimUntil">clock_timestamp()
              ORDER BY id FOR KEY SHARE
              ON CONFLICT ("inviteId") DO NOTHING`;
          }
          return created;
        },
        { isolationLevel: "ReadCommitted", maxWait: 2000, timeout: 5000 },
      );
    },

    async replaceVerificationToken({ identifier, tokenHash, expires }) {
      await prisma.$transaction(async (tx) => {
        await tx.verificationToken.deleteMany({ where: { identifier } });
        await tx.verificationToken.create({
          data: {
            identifier,
            token: tokenHash,
            expires,
          },
        });
      });
    },

    async consumeVerificationTokenAndVerifyUser({ tokenHash, now }) {
      return prisma.$transaction(async (tx) => {
        const record = await tx.verificationToken.findUnique({
          where: { token: tokenHash },
        });
        if (!record || !record.identifier.startsWith("verify:") || record.expires <= now) {
          if (record && record.expires <= now) {
            await tx.verificationToken.delete({ where: { token: tokenHash } }).catch(() => undefined);
          }
          return { ok: false as const };
        }
        const email = record.identifier.slice("verify:".length);
        const deleted = await tx.verificationToken.deleteMany({
          where: { token: tokenHash, identifier: record.identifier },
        });
        if (deleted.count !== 1) {
          return { ok: false as const };
        }

        const user = await tx.user.findUnique({
          where: { email },
          select: { id: true, email: true, passwordHash: true, betaRemoval: { select: { userId: true } } },
        });
        if (!user || !user.passwordHash || user.betaRemoval) {
          return { ok: false as const };
        }

        await tx.user.update({
          where: { id: user.id },
          data: { emailVerified: now },
        });
        return { ok: true as const, userId: user.id, email: user.email };
      });
    },

    async createDatabaseSession({ userId, sessionToken, expires }) {
      await prisma.session.create({
        data: {
          userId,
          sessionToken,
          expires,
        },
      });
    },

    async consumeResetTokenAndUpdatePassword({ tokenHash, passwordHash, now }) {
      return prisma.$transaction(async (tx) => {
        const record = await tx.verificationToken.findUnique({
          where: { token: tokenHash },
        });
        if (!record || !record.identifier.startsWith("reset:") || record.expires <= now) {
          if (record && record.expires <= now) {
            await tx.verificationToken.delete({ where: { token: tokenHash } }).catch(() => undefined);
          }
          return { ok: false as const };
        }
        const email = record.identifier.slice("reset:".length);
        const deleted = await tx.verificationToken.deleteMany({
          where: { token: tokenHash, identifier: record.identifier },
        });
        if (deleted.count !== 1) {
          return { ok: false as const };
        }

        const user = await tx.user.findUnique({
          where: { email },
          select: { id: true, passwordHash: true, betaRemoval: { select: { userId: true } } },
        });
        if (!user || !user.passwordHash || user.betaRemoval) {
          return { ok: false as const };
        }

        await tx.user.update({
          where: { id: user.id },
          data: { passwordHash },
        });
        // Immediately invalidate all existing sessions after a password reset.
        await tx.session.deleteMany({ where: { userId: user.id } });
        return { ok: true as const, userId: user.id };
      });
    },
  };
}
