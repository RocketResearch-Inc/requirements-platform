/**
 * Durable bonus credit balance operations and monthly-first discovery allowance
 * reservation with exact-bucket refunding.
 *
 * Spending order:
 * 1. Rolling 30-day included Pro allowance (`ai-discovery-monthly`) first.
 * 2. Non-expiring purchased bonus credits (`User.aiDiscoveryBonusCredits`) only
 *    after the monthly allowance is exhausted, still respecting the shared daily
 *    deployment safety cap.
 * 3. Failed upstream discovery runs refund strictly to the bucket that paid.
 */

import type { Prisma, PrismaClient } from "@prisma/client";
import type { MonthlyQuotaOutcome, SharedDailyCapOutcome } from "../write-rate-limit.ts";
import type { AiQuotaSnapshot } from "./service.ts";

export interface DiscoveryBonusCreditRepository {
  getBonusCredits(userId: string): Promise<number>;
  reserveBonusCredit(
    userId: string,
    admit: (tx: Prisma.TransactionClient) => Promise<SharedDailyCapOutcome>,
  ): Promise<null | { ok: false; response: Response } | { ok: true; remaining: number; release(): Promise<void> }>;
}

// Always lock the account before its purchases. Reversals and provider refunds
// must affect only the purchase that funded the request, even with overlapping scans.
export function createPrismaDiscoveryCreditRepo(prisma: PrismaClient): DiscoveryBonusCreditRepository {
  return {
    async getBonusCredits(userId) {
      const row = await prisma.user.findUnique({
        where: { id: userId }, select: { aiDiscoveryBonusCredits: true },
      });
      return row?.aiDiscoveryBonusCredits ?? 0;
    },

    async reserveBonusCredit(userId, admit) {
      return prisma.$transaction(async (tx) => {
        const [user] = await tx.$queryRaw<Array<{ balance: number }>>`
          SELECT "aiDiscoveryBonusCredits" AS balance FROM "User" WHERE id = ${userId} FOR UPDATE
        `;
        if (!user?.balance) return null;
        const [purchase] = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "AiCreditPurchase" WHERE "userId" = ${userId} AND "creditScope" = 'DISCOVERY'
            AND "creditsSpent" + "creditsRevoked" < "creditsGranted"
          ORDER BY "grantedAt", id LIMIT 1 FOR UPDATE
        `;
        if (!purchase) throw new Error("Discovery ledger requires reconciliation");
        // The daily reservation and debit commit together. A rejection never needs compensation.
        const shared = await admit(tx);
        if (!shared.ok) return shared;
        await tx.$executeRaw`UPDATE "AiCreditPurchase" SET "creditsSpent" = "creditsSpent" + 1,
          "updatedAt" = NOW() AT TIME ZONE 'UTC' WHERE id = ${purchase.id}`;
        await tx.user.update({ where: { id: userId }, data: { aiDiscoveryBonusCredits: { decrement: 1 } },
          select: { id: true } });
        return {
          ok: true as const,
          remaining: user.balance - 1,
          release: async () => {
            await prisma.$transaction(async (refund) => {
              await refund.$queryRaw`SELECT id FROM "User" WHERE id = ${userId} FOR UPDATE`;
              const [row] = await refund.$queryRaw<Array<{ available: boolean }>>`
                UPDATE "AiCreditPurchase" SET "creditsSpent" = "creditsSpent" - 1,
                  "updatedAt" = NOW() AT TIME ZONE 'UTC'
                WHERE id = ${purchase.id} AND "userId" = ${userId} AND "creditsSpent" > 0
                RETURNING "creditsSpent" + "creditsRevoked" < "creditsGranted" AS available
              `;
              if (!row) throw new Error("Missing discovery reservation");
              if (row.available) {
                await refund.user.update({ where: { id: userId }, data: { aiDiscoveryBonusCredits: { increment: 1 } },
                  select: { id: true } });
              }
            });
          },
        };
      });
    },
  };
}

export type DiscoveryAllowanceReservation =
  | {
      ok: true;
      source: "monthly" | "bonus";
      quota: AiQuotaSnapshot;
      bonusCredits?: number;
      release: () => Promise<void>;
    }
  | {
      ok: false;
      statusCode: 429 | 503;
      error: string;
      scope?: "personal" | "shared";
      quota?: AiQuotaSnapshot;
      sharedQuota?: { remaining: number; limit: number; resetAt?: string };
      bonusCredits?: number;
    };

export async function reserveDiscoveryAllowance(params: {
  userId: string;
  monthlyLimit: number;
  dailyAttempts: number;
  enforceMonthly: () => Promise<MonthlyQuotaOutcome>;
  enforceSharedDaily: (tx: Prisma.TransactionClient) => Promise<SharedDailyCapOutcome>;
  creditRepo: DiscoveryBonusCreditRepository;
}): Promise<DiscoveryAllowanceReservation> {
  const { userId, monthlyLimit, enforceMonthly, enforceSharedDaily, creditRepo } = params;
  const monthly = await enforceMonthly();
  if (monthly.ok) {
    return {
      ok: true,
      source: "monthly",
      quota: {
        remaining: monthly.remaining,
        limit: monthly.limit,
        windowDays: 30,
        resetAt: new Date(monthly.resetAtMs).toISOString(),
      },
      release: monthly.release,
    };
  }

  const body = (await monthly.response.json().catch(() => ({}))) as {
    error?: string;
    scope?: "personal" | "shared";
    quota?: AiQuotaSnapshot;
    sharedQuota?: { remaining: number; limit: number; resetAt?: string };
  };

  // Only fall back to bonus credits when the member's personal monthly allowance is exhausted
  // (never bypass shared daily capacity limits or mask a 503 backing-store outage).
  if (monthly.response.status !== 429 || body.scope !== "personal") {
    return {
      ok: false,
      statusCode: monthly.response.status === 503 ? 503 : 429,
      error:
        body.error ??
        `Monthly External Solution Discovery allowance reached (${monthlyLimit} per 30 days).`,
      ...(body.scope ? { scope: body.scope } : {}),
      ...(body.quota ? { quota: body.quota } : {}),
      ...(body.sharedQuota ? { sharedQuota: body.sharedQuota } : {}),
    };
  }

  let reservation;
  try {
    reservation = await creditRepo.reserveBonusCredit(userId, enforceSharedDaily);
  } catch {
    return {
      ok: false,
      statusCode: 503,
      error: "AI quota checks are temporarily unavailable.",
    };
  }

  if (reservation === null) {
    return {
      ok: false,
      statusCode: 429,
      error:
        body.error ??
        `Monthly External Solution Discovery allowance reached (${monthlyLimit} per 30 days).`,
      scope: "personal",
      quota: body.quota ?? { remaining: 0, limit: monthlyLimit, windowDays: 30 },
      bonusCredits: 0,
    };
  }

  if (!reservation.ok) {
    const shared = reservation;
    const sharedBody = (await shared.response.json().catch(() => ({}))) as {
      error?: string;
      scope?: "personal" | "shared";
      sharedQuota?: { remaining: number; limit: number; resetAt?: string };
    };
    return {
      ok: false,
      statusCode: shared.response.status === 503 ? 503 : 429,
      error:
        sharedBody.error ??
        "Shared daily AI capacity reached. Your bonus credits were not charged. Try again after the next reset.",
      scope: sharedBody.scope ?? "shared",
      ...(sharedBody.sharedQuota ? { sharedQuota: sharedBody.sharedQuota } : {}),
    };
  }

  let released: Promise<void> | undefined;
  return {
    ok: true,
    source: "bonus",
    quota: body.quota ?? { remaining: 0, limit: monthlyLimit, windowDays: 30 },
    bonusCredits: reservation.remaining,
    release: () => (released ??= reservation.release()),
  };
}
