/**
 * Pure requester-accepted completion count helpers.
 *
 * Product & Privacy rules:
 * 1. Derived strictly from requester-accepted solutions on PUBLIC projects so
 *    private project activity NEVER leaks into public badge counts.
 * 2. Represents requester acceptance history ONLY — NOT independent platform
 *    quality verification, endorsement, or paid account status.
 * 3. Never buyable or conflated with paid Official / conceptual Pro status.
 */

export type CompletionHistoryTier = "NONE" | "ONE_ACCEPTED" | "MULTI_ACCEPTED" | "SEASONED_HISTORY";

export interface EarnedCompletionBadge {
  publicAcceptedCount: number;
  level: CompletionHistoryTier;
  label: string;
  shortLabel: string;
  description: string;
}

/**
 * Counts only requester-accepted solutions belonging to PUBLIC projects so
 * private project participation never leaks through public profile/badge counts.
 */
export function countPublicAcceptedSolutions(
  solutions: ReadonlyArray<{ status: string; projectVisibility: "PUBLIC" | "PRIVATE" }>,
): number {
  let count = 0;
  for (const sol of solutions) {
    if (sol.status === "ACCEPTED" && sol.projectVisibility === "PUBLIC") {
      count += 1;
    }
  }
  return count;
}

/**
 * Resolves a factual completion-history badge strictly from public
 * requester-accepted solution counts (never paid status, never private projects).
 */
export function resolveEarnedCompletionBadge(publicAcceptedCount: number): EarnedCompletionBadge {
  const count = Math.max(0, Math.floor(Number.isFinite(publicAcceptedCount) ? publicAcceptedCount : 0));

  if (count === 0) {
    return {
      publicAcceptedCount: 0,
      level: "NONE",
      label: "",
      shortLabel: "",
      description: "No public requester-accepted solutions yet.",
    };
  }

  const plural = count === 1 ? "solution" : "solutions";
  const level: CompletionHistoryTier =
    count >= 3 ? "SEASONED_HISTORY" : count === 2 ? "MULTI_ACCEPTED" : "ONE_ACCEPTED";

  return {
    publicAcceptedCount: count,
    level,
    label: `${count} Requester-Accepted (Public)`,
    shortLabel: `${count} Accepted`,
    description: `Count of ${count} public requester-accepted ${plural}. Reflects requester acceptance decisions only — not independent platform verification, endorsement, or paid status. Private projects are excluded.`,
  };
}

/**
 * Non-negotiable Pro Membership integrity invariants:
 * - Equal 1-account = 1-vote weight is ALWAYS preserved.
 * - Live recurring billing / pricing checkout remains disabled until policy & pricing approval.
 */
export const PRO_MEMBERSHIP_INVARIANTS = {
  liveBillingEnabled: false as const,
  equalVoteWeightPreserved: true as const,
  voteWeightMultiplier: 1 as const,
};
