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

import type { PrismaClient } from "@prisma/client";
import type { MonthlyQuotaOutcome, SharedDailyCapOutcome } from "../write-rate-limit.ts";
import type { AiQuotaSnapshot } from "./service.ts";

export interface DiscoveryBonusCreditRepository {
  getBonusCredits(userId: string): Promise<number>;
  /** Atomically decrements 1 bonus credit if balance > 0; returns remaining balance or null if 0. */
  reserveBonusCredit(userId: string): Promise<number | null>;
  /** Atomically refunds 1 bonus credit; returns updated balance. */
  refundBonusCredit(userId: string): Promise<number>;
}

export function createPrismaDiscoveryCreditRepo(
  prisma: PrismaClient,
): DiscoveryBonusCreditRepository {
  return {
    async getBonusCredits(userId: string): Promise<number> {
      const row = await prisma.user.findUnique({
        where: { id: userId },
        select: { aiDiscoveryBonusCredits: true },
      });
      return Math.max(0, row?.aiDiscoveryBonusCredits ?? 0);
    },

    async reserveBonusCredit(userId: string): Promise<number | null> {
      const rows = await prisma.$queryRaw<Array<{ balance: number }>>`
        UPDATE "User"
        SET "aiDiscoveryBonusCredits" = "aiDiscoveryBonusCredits" - 1,
            "updatedAt" = NOW() AT TIME ZONE 'UTC'
        WHERE "id" = ${userId}
          AND "aiDiscoveryBonusCredits" > 0
        RETURNING "aiDiscoveryBonusCredits" AS "balance"
      `;
      return rows.length === 1 ? rows[0].balance : null;
    },

    async refundBonusCredit(userId: string): Promise<number> {
      const rows = await prisma.$queryRaw<Array<{ balance: number }>>`
        UPDATE "User"
        SET "aiDiscoveryBonusCredits" = "aiDiscoveryBonusCredits" + 1,
            "updatedAt" = NOW() AT TIME ZONE 'UTC'
        WHERE "id" = ${userId}
        RETURNING "aiDiscoveryBonusCredits" AS "balance"
      `;
      return rows[0]?.balance ?? 0;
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
  enforceSharedDaily: () => Promise<SharedDailyCapOutcome>;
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

  let remainingBonus: number | null;
  try {
    remainingBonus = await creditRepo.reserveBonusCredit(userId);
  } catch {
    return {
      ok: false,
      statusCode: 503,
      error: "AI quota checks are temporarily unavailable.",
    };
  }

  if (remainingBonus === null) {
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

  let refunded: Promise<void> | undefined;
  const refundBonusOnce = () =>
    (refunded ??= creditRepo.refundBonusCredit(userId).then(() => undefined));

  const shared = await enforceSharedDaily();
  if (!shared.ok) {
    await refundBonusOnce().catch(() => {});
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
      bonusCredits: remainingBonus + 1,
    };
  }

  return {
    ok: true,
    source: "bonus",
    quota: body.quota ?? { remaining: 0, limit: monthlyLimit, windowDays: 30 },
    bonusCredits: remainingBonus,
    release: refundBonusOnce,
  };
}
