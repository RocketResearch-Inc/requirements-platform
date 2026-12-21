/**
 * Pure presentation helpers for bounty status & simulated/mock distinction.
 *
 * Ensures local/mock billing (`provider === "MOCK"`) is always clearly labeled
 * as simulated/mock, while real provider transactions (`provider === "STRIPE"`)
 * are never labeled as mock.
 */

export type BountyProviderKind = "MOCK" | "STRIPE";
export type BountyDisplayStatus = "UNFUNDED" | "FUNDED" | "RELEASED" | "REFUNDED" | "DISPUTED";

export interface BountyDisplaySubject {
  amountCents: number;
  currency?: string | null;
  status: BountyDisplayStatus;
  provider: BountyProviderKind;
}

export function isSimulatedBounty(bounty: Pick<BountyDisplaySubject, "provider">): boolean {
  return bounty.provider === "MOCK";
}

export function formatBountyAmount(amountCents: number): string {
  const dollars = amountCents / 100;
  const hasCents = amountCents % 100 !== 0;
  return `$${dollars.toLocaleString("en-US", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  })}`;
}

/**
 * Formats the concise listing badge (e.g., on /explore):
 * - MOCK   -> "$1,500 Bounty (Simulated · Mock)"
 * - STRIPE -> "$1,500 Bounty"
 */
export function formatBountyListLabel(bounty: BountyDisplaySubject): string {
  const amount = formatBountyAmount(bounty.amountCents);
  if (isSimulatedBounty(bounty)) {
    return `${amount} Reward (Simulated · Mock)`;
  }
  return `${amount} Reward`;
}

/**
 * Formats the detailed project-view badge (e.g., on /projects/[slug]):
 * - MOCK   -> "$1,500 Simulated Reward (Mock · FUNDED)"
 * - STRIPE -> "$1,500 Reward (FUNDED)"
 */
export function formatBountyDetailLabel(bounty: BountyDisplaySubject): string {
  const amount = formatBountyAmount(bounty.amountCents);
  if (isSimulatedBounty(bounty)) {
    return `${amount} Simulated Reward (Mock · ${bounty.status})`;
  }
  return `${amount} Reward (${bounty.status})`;
}

/**
 * Formats the requester's "Accept Solution" button label so simulated mock
 * rewards are distinguished from real provider rewards whose live payout is paused.
 */
export function formatAcceptButtonLabel(params: {
  hasFundedBounty: boolean;
  bountyProvider?: BountyProviderKind | null;
}): string {
  if (!params.hasFundedBounty) return "Accept Solution";
  if (params.bountyProvider === "MOCK") {
    return "Accept Solution (Simulated Mock Reward)";
  }
  return "Accept Solution (Payout Paused)";
}

/**
 * Formats the post-acceptance status notice shown to the requester.
 */
export function formatAcceptNotice(params: {
  bountyPayoutStatus?: string;
  bountyProvider?: BountyProviderKind | null;
}): string {
  if (params.bountyPayoutStatus === "PAUSED_PENDING_INTEGRATION") {
    if (params.bountyProvider === "MOCK") {
      return "Solution accepted and project marked complete. Attached reward uses simulated local mock billing (no real funds transferred).";
    }
    return "Solution accepted and project marked complete. Live reward payout transfer remains paused pending billing integration.";
  }
  return "Solution accepted and project marked complete.";
}

export function formatComposerBountyLabel(isMockBilling: boolean): string {
  return isMockBilling
    ? "Optional Reward / Price (Official Account · Simulated Mock)"
    : "Optional Reward / Price (Official Account Only)";
}

export function formatComposerBountyHint(params: {
  isAuthenticated: boolean;
  canOfferBounty: boolean;
  isMockBilling: boolean;
}): string {
  if (params.isAuthenticated && !params.canOfferBounty) {
    return "Offering a reward requires a paid Official Account. Public & private projects remain free.";
  }
  if (params.isMockBilling) {
    return "Local simulated mock billing is active — no real charges or payouts occur (Official Account required to offer a reward).";
  }
  return "Optional paid reward / price offer (Official Account required).";
}

export const SOLUTION_WITHDRAWN_EVENT = "requirements:solution-withdrawn";

/**
 * Pure state-transition helper determining whether a proposal form's
 * submission success banner should remain visible after a state update.
 */
export function shouldClearSubmissionBanner(params: {
  currentlyShown: boolean;
  withdrawnEventReceived?: boolean;
  previousViewerSolutionStatus?: string | null;
  nextViewerSolutionStatus?: string | null;
}): boolean {
  if (!params.currentlyShown) return false;
  if (params.withdrawnEventReceived) return true;
  if (
    params.nextViewerSolutionStatus === "WITHDRAWN" &&
    params.previousViewerSolutionStatus !== "WITHDRAWN"
  ) {
    return true;
  }
  return false;
}
