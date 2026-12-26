import { getEffectiveAccountTier, type SubscriptionRecord } from "./entitlements.ts";
import { resolveVisiblePinnedSolution, shouldDisplayProSupporterBadge, type PinnedSolutionCandidate } from "./pro-membership-service.ts";
import { buildProposalDeepLink } from "./account-summary.ts";

export const displayAuthorSelect = {
  id: true, username: true, name: true, image: true, showProBadge: true,
  subscriptions: {
    where: { status: "ACTIVE" },
    select: { plan: true, status: true, currentPeriodEnd: true },
  },
} as const;

type DisplayAuthor = {
  id: string;
  name: string | null;
  username: string | null;
  image?: string | null;
  subscriptions: readonly SubscriptionRecord[];
  showProBadge: boolean;
  pinnedSolutionId?: string | null;
};

function membership(author: DisplayAuthor, now: Date) {
  const accountTier = getEffectiveAccountTier(author.subscriptions, now);
  return {
    id: author.id, accountTier, showProBadge: author.showProBadge,
    hasActiveOfficialSubscription: accountTier === "OFFICIAL",
    hasActiveProSubscription: accountTier !== "FREE",
    pinnedSolutionId: author.pinnedSolutionId,
  };
}

/** Only return the display identity. Never serialize a hidden tier, pin ID or subscription details. */
export function publicAuthor(author: DisplayAuthor, now = new Date()) {
  const owner = membership(author, now);
  const proBadge = shouldDisplayProSupporterBadge(owner);
  const accountTier = owner.accountTier === "OFFICIAL" || proBadge ? owner.accountTier : "FREE";
  return { id: author.id, username: author.username, name: author.name, image: author.image ?? null, accountTier, proBadge };
}

export function publicPin(author: DisplayAuthor, candidate?: PinnedSolutionCandidate, now = new Date()) {
  const pin = resolveVisiblePinnedSolution(membership(author, now), candidate);
  return pin ? { title: pin.project.title, href: buildProposalDeepLink(pin.project.slug, pin.id) } : null;
}

export function featuredWhere(now: Date) {
  return {
    visibility: "PUBLIC" as const,
    status: { in: ["OPEN" as const, "EVALUATING" as const] },
    featuredUntil: { gt: now },
    author: { subscriptions: { some: {
      status: "ACTIVE" as const,
      plan: { in: ["PRO" as const, "OFFICIAL" as const] },
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
    } } },
  };
}
