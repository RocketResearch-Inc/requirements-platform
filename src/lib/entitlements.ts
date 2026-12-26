/**
 * Central Entitlements & Access Policy Engine for Requirements.
 *
 * Key product rules:
 * - Projects are PUBLIC by default; privacy settings (PRIVATE / invite-only)
 *   are available to ALL account holders without a paid upgrade.
 * - Adding requirements (public or private), voting, and proposing solutions
 *   require only an account.
 * - ONLY offering a price / paid bounty is restricted to users paying for an
 *   Official Account (in hosted mode with simulated billing enabled).
 * - Any account holder (Free or Official) can earn payouts for accepted solutions.
 */

import type { PlatformConfig } from "./config.ts";

export type AccountTier = "FREE" | "PRO" | "OFFICIAL";
export type SubscriptionPlanType = "PRO" | "OFFICIAL";
export type UserRole = "USER" | "ADMIN";
export type SubscriptionStatus = "ACTIVE" | "PAST_DUE" | "CANCELLED";
export type ProjectVisibility = "PUBLIC" | "PRIVATE";
export type ProjectStatus = "DRAFT" | "OPEN" | "EVALUATING" | "ACCEPTED" | "CANCELLED";

export interface EntitlementUser {
  id: string;
  email: string;
  emailVerified: Date | null;
  username?: string | null;
  name?: string | null;
  image?: string | null;
  role: UserRole;
  accountTier: AccountTier;
  hasActiveOfficialSubscription: boolean;
  /** True when user holds an active, non-expired PRO (or OFFICIAL) subscription. */
  hasActiveProSubscription?: boolean;
  feedInstructionsDismissedAt?: Date | null;
  showProBadge?: boolean;
  pinnedSolutionId?: string | null;
}

export interface ProjectPolicySubject {
  id: string;
  authorId: string;
  visibility: ProjectVisibility;
  status: ProjectStatus;
  acceptedSolutionAuthorId?: string | null;
}

export interface ProjectInviteGrant {
  invitedUserId?: string | null;
  email?: string | null;
  token: string;
  expiresAt?: Date | null;
  revokedAt?: Date | null;
}

export interface ProjectAccessContext {
  invites?: ProjectInviteGrant[];
  inviteToken?: string | null;
  now?: Date;
}

export interface SubscriptionRecord {
  plan?: SubscriptionPlanType;
  status: SubscriptionStatus;
  currentPeriodEnd?: Date | null;
}

/**
 * Checks whether a user has an ACTIVE subscription with a recognized plan and
 * a current billing period. Historical Official subscriptions were backfilled
 * with their plan by the Pro Membership migration.
 */
export function hasValidActiveSubscription(
  subscriptions: readonly SubscriptionRecord[],
  now: Date = new Date(),
  plan?: SubscriptionPlanType,
): boolean {
  return subscriptions.some((sub) => {
    if (sub.plan !== "OFFICIAL" && sub.plan !== "PRO") return false;
    if (sub.status !== "ACTIVE") return false;
    if (sub.currentPeriodEnd && !(sub.currentPeriodEnd.getTime() > now.getTime())) return false;
    return plan === undefined || sub.plan === plan;
  });
}

export function getEffectiveAccountTier(
  subscriptions: readonly SubscriptionRecord[],
  now: Date = new Date(),
): AccountTier {
  if (hasValidActiveSubscription(subscriptions, now, "OFFICIAL")) return "OFFICIAL";
  if (hasValidActiveSubscription(subscriptions, now, "PRO")) return "PRO";
  return "FREE";
}

export function isOfficialAccountActive(
  user: Pick<EntitlementUser, "accountTier" | "hasActiveOfficialSubscription"> | null | undefined,
): boolean {
  return Boolean(user && user.accountTier === "OFFICIAL" && user.hasActiveOfficialSubscription);
}

/**
 * Active Pro and Official plans both include Pro utilities. A cached paid
 * tier alone cannot grant access after the subscription lapses.
 */
export function isProMemberActive(
  user: Pick<EntitlementUser, "accountTier" | "hasActiveOfficialSubscription" | "hasActiveProSubscription"> | null | undefined,
): boolean {
  return Boolean(
    user && user.accountTier !== "FREE" && (user.hasActiveProSubscription || isOfficialAccountActive(user)),
  );
}

export function canUseProFeatures(user: EntitlementUser | null | undefined): boolean {
  return isProMemberActive(user);
}

/**
 * Clearly labeled Sponsored / Featured placement eligibility:
 * requires active Pro/Official membership, project ownership, PUBLIC visibility,
 * OPEN/EVALUATING status, and hosted mode. Never alters organic vote counts.
 */
export function canFeatureProject(
  user: EntitlementUser | null | undefined,
  project: ProjectPolicySubject,
  config: PlatformConfig,
): boolean {
  if (config.platformMode !== "hosted") return false;
  if (!isProMemberActive(user)) return false;
  if (!user || user.id !== project.authorId) return false;
  if (project.visibility !== "PUBLIC") return false;
  return project.status === "OPEN" || project.status === "EVALUATING";
}

export function isEmailAllowedForInstance(
  email: string,
  config: Pick<PlatformConfig, "allowedEmailDomains" | "restrictedBeta" | "selfEnrollBeta" | "betaAllowedEmails">,
): boolean {
  if (config.restrictedBeta && !config.selfEnrollBeta && !config.betaAllowedEmails?.includes(email.trim().toLowerCase())) return false;
  if (config.allowedEmailDomains.length === 0) return true;
  const parts = email.trim().toLowerCase().split("@");
  if (parts.length !== 2 || !parts[1]) return false;
  return config.allowedEmailDomains.includes(parts[1]);
}

/** Recheck current membership on every session lookup, including pre-existing sessions. */
export function isAdmittedAccount(
  user: { email: string; emailVerified?: Date | null } | null | undefined,
  config: PlatformConfig,
): boolean {
  return Boolean(user?.email && !config.allowReadOnlyPreview &&
    (!config.restrictedBeta || user.emailVerified) && isEmailAllowedForInstance(user.email, config));
}

// Reviewing a beta report must not give the reviewer the owner's write controls.
// Keep the non-beta administrator workflow separate.
export function canManageOwnedResource(
  user: EntitlementUser | null | undefined,
  ownerId: string,
  config: PlatformConfig,
): boolean {
  if (!user || config.allowReadOnlyPreview) return false;
  if (config.restrictedBeta) return user.id === ownerId && isAdmittedAccount(user, config);
  return user.id === ownerId || user.role === "ADMIN";
}

export function canBrowsePublic(
  user: EntitlementUser | null | undefined,
  config: PlatformConfig,
): boolean {
  if (config.restrictedBeta && !config.selfEnrollBeta) return isAdmittedAccount(user, config);
  if (config.requireAuthToBrowse) {
    return config.restrictedBeta ? isAdmittedAccount(user, config) : Boolean(user);
  }
  return true;
}

/**
 * Requirements Feed (`/`, `/explore`, `GET /api/projects`) is browsable without signing in
 * whenever `REQUIRE_AUTH_TO_BROWSE` is false (the default for `public` and `self-enroll-beta`).
 * Strict allowlist `restricted-beta` always requires an admitted signed-in account.
 */
export function canAccessFeed(
  user: EntitlementUser | null | undefined,
  config: PlatformConfig,
): boolean {
  if (config.restrictedBeta && !config.selfEnrollBeta) return isAdmittedAccount(user, config);
  if (user) {
    if (config.allowReadOnlyPreview) return false;
    return config.restrictedBeta ? isAdmittedAccount(user, config) : true;
  }
  return !config.requireAuthToBrowse;
}

/** Any authenticated account holder can create public (default) requirements. */
export function canCreateProject(user: EntitlementUser | null | undefined): boolean {
  return Boolean(user);
}

/**
 * Privacy settings are available to ALL account holders without requiring a paid Official Account.
 */
export function canCreatePrivateProject(user: EntitlementUser | null | undefined): boolean {
  return Boolean(user);
}

/**
 * Offering a bounty is currently available to active Official Accounts in
 * hosted deployments with simulated billing enabled.
 */
export function canOfferBounty(
  user: EntitlementUser | null | undefined,
  config: PlatformConfig,
): boolean {
  if (config.platformMode !== "hosted") return false;
  if (config.allowReadOnlyPreview || config.billingProvider !== "mock") return false;
  return isOfficialAccountActive(user);
}

/** An email-targeted invitation requires a verified address, including when
 * the address resolved to a user ID at invitation time. Honor both bindings. */
export function matchesTargetedInvite(
  user: Pick<EntitlementUser, "id" | "email" | "emailVerified">,
  invite: Pick<ProjectInviteGrant, "email" | "invitedUserId">,
): boolean {
  if (invite.invitedUserId && invite.invitedUserId !== user.id) return false;
  if (!invite.email) return invite.invitedUserId === user.id;
  return Boolean(user.emailVerified && user.email.trim().toLowerCase() === invite.email.trim().toLowerCase());
}

/**
 * Strict server-side isolation for private projects.
 */
export function canAccessProject(
  user: EntitlementUser | null | undefined,
  project: ProjectPolicySubject,
  config: PlatformConfig,
  context: ProjectAccessContext = {},
): boolean {
  if (project.visibility === "PUBLIC") {
    if (!canBrowsePublic(user, config)) return false;
    if (project.status === "DRAFT") {
      if (config.restrictedBeta && !isAdmittedAccount(user, config)) return false;
      return Boolean(user && (user.id === project.authorId || user.role === "ADMIN"));
    }
    return true;
  }

  // Private project access checks: always require an admitted account in restricted/self-enroll beta.
  if (config.restrictedBeta && !isAdmittedAccount(user, config)) return false;

  if (user && (user.id === project.authorId || user.role === "ADMIN")) {
    return true;
  }

  if (user && project.acceptedSolutionAuthorId && user.id === project.acceptedSolutionAuthorId) {
    return true;
  }

  const now = context.now ?? new Date();
  const activeInvites = (context.invites ?? []).filter((inv) => {
    if (inv.revokedAt) return false;
    if (inv.expiresAt && inv.expiresAt.getTime() <= now.getTime()) return false;
    return true;
  });

  for (const invite of activeInvites) {
    // Legacy bearer and ID-only grants are preserved but inactive in restricted/self-enroll beta.
    if (config.restrictedBeta && !invite.email) continue;
    if (invite.email || invite.invitedUserId) {
      if (user && matchesTargetedInvite(user, invite)) return true;
    } else if (context.inviteToken?.trim() && invite.token === context.inviteToken) {
      return true;
    }
  }

  return false;
}

/**
 * Community voting applies only to PUBLIC, OPEN projects by signed-in verified accounts.
 */
export function canVoteOnProject(
  user: EntitlementUser | null | undefined,
  project: ProjectPolicySubject,
): boolean {
  if (!user) return false;
  if (!user.emailVerified) return false;
  if (project.visibility !== "PUBLIC") return false;
  if (project.status !== "OPEN" && project.status !== "EVALUATING") return false;
  return true;
}

/**
 * Any signed-in account holder (other than the requester) with access to an active
 * project can submit a proposed solution and earn any attached bounty if accepted.
 */
export function canSubmitSolution(
  user: EntitlementUser | null | undefined,
  project: ProjectPolicySubject,
  config: PlatformConfig,
  context: ProjectAccessContext = {},
): boolean {
  if (!user) return false;
  if (user.id === project.authorId) return false;
  if (project.status !== "OPEN" && project.status !== "EVALUATING") return false;
  return canAccessProject(user, project, config, context);
}

/**
 * Only the original requester can evaluate solutions and accept a winner.
 */
export function canEvaluateSolutions(
  user: EntitlementUser | null | undefined,
  project: ProjectPolicySubject,
): boolean {
  if (!user) return false;
  return user.id === project.authorId;
}
