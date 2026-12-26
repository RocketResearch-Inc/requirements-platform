import { site } from "./site.ts";
/**
 * Pure presentation & filtering helpers for the signed-in user's Account / Activity view
 * and mode-aware root metadata.
 */

import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  matchesTargetedInvite,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";

export interface SharedPrivateInviteRecord {
  id: string;
  invitedUserId: string | null;
  email: string | null;
  revokedAt: Date | null;
  expiresAt: Date | null;
  project: {
    id: string;
    slug: string;
    title: string;
    status: string;
    visibility: "PUBLIC" | "PRIVATE";
    authorId: string;
  };
}

/**
 * Filters a user's candidate invite records down to active, non-revoked, non-expired
 * PRIVATE projects owned by someone else, deduplicated by project ID.
 */
export function selectActiveSharedPrivateProjects<T extends SharedPrivateInviteRecord>(
  invites: readonly T[],
  user: Pick<EntitlementUser, "id" | "email" | "emailVerified">,
  now: Date = new Date(),
): T[] {
  const seenProjectIds = new Set<string>();
  const active: T[] = [];

  for (const inv of invites) {
    if (inv.revokedAt) continue;
    if (inv.expiresAt && inv.expiresAt.getTime() <= now.getTime()) continue;
    if (inv.project.visibility !== "PRIVATE") continue;
    if (inv.project.authorId === user.id) continue;

    if (!matchesTargetedInvite(user, inv)) continue;

    if (seenProjectIds.has(inv.project.id)) continue;
    seenProjectIds.add(inv.project.id);
    active.push(inv);
  }

  return active;
}

export interface AccountSolutionRecord {
  id: string;
  summary: string;
  status: string;
  project: ProjectPolicySubject & {
    slug: string;
    title: string;
    invites?: ProjectInviteGrant[];
  };
}

/**
 * Filters the signed-in user's submitted solutions so revoked or expired private
 * projects NEVER leak their title, slug, status, or existence on `/account`.
 */
export function selectVisibleAccountSolutions<T extends AccountSolutionRecord>(
  solutions: readonly T[],
  user: EntitlementUser,
  config: PlatformConfig,
  now: Date = new Date(),
): T[] {
  return solutions.filter((sol) =>
    canAccessProject(user, sol.project, config, {
      invites: sol.project.invites ?? [],
      now,
    }),
  );
}

export interface AccountStarredRecord {
  projectId: string;
  project: ProjectPolicySubject & {
    slug: string;
    title: string;
    voteCount: number;
    invites?: ProjectInviteGrant[];
  };
}

/**
 * Filters a user's starred requirements so revoked or expired private projects
 * never leak metadata on `/account`.
 */
export function selectVisibleStarredProjects<T extends AccountStarredRecord>(
  stars: readonly T[],
  user: EntitlementUser,
  config: PlatformConfig,
  now: Date = new Date(),
): T[] {
  return stars.filter((star) =>
    canAccessProject(user, star.project, config, {
      invites: star.project.invites ?? [],
      now,
    }),
  );
}

export interface AccountPledgeRecord {
  id: string;
  serviceName: string;
  quotaLabel: string;
  status: string;
  project: ProjectPolicySubject & {
    slug: string;
    title: string;
    invites?: ProjectInviteGrant[];
  };
}

/**
 * Filters a user's posted service pledges so revoked or expired private
 * projects never leak metadata on `/account`.
 */
export function selectVisibleAccountPledges<T extends AccountPledgeRecord>(
  pledges: readonly T[],
  user: EntitlementUser,
  config: PlatformConfig,
  now: Date = new Date(),
): T[] {
  return pledges.filter((pledge) =>
    canAccessProject(user, pledge.project, config, {
      invites: pledge.project.invites ?? [],
      now,
    }),
  );
}

/**
 * Produces a deterministic, HTML-id-safe anchor for a proposal card.
 */
export function buildProposalAnchorId(solutionId: string): string {
  const safe = solutionId.trim().replace(/[^A-Za-z0-9_-]/g, "");
  return safe ? `proposal-${safe}` : "proposed-solutions";
}

/**
 * Builds an accessible deep link from `/account` directly to the user's
 * authorized proposal on `/projects/[slug]`.
 */
export function buildProposalDeepLink(projectSlug: string, solutionId: string): string {
  return `/projects/${encodeURIComponent(projectSlug)}#${buildProposalAnchorId(solutionId)}`;
}

/**
 * Resolves a URL hash (e.g. `#proposal-abc123`) against the list of proposals
 * currently authorized and rendered for the viewer. Returns `null` gracefully
 * if the hash does not match any visible proposal (no existence leak or crash).
 */
export function resolveVisibleProposalHashTarget(
  hash: string,
  visibleSolutionIds: readonly string[],
): string | null {
  const normalized = hash.replace(/^#/, "").trim();
  if (!normalized.startsWith("proposal-")) return null;
  for (const id of visibleSolutionIds) {
    const anchor = buildProposalAnchorId(id);
    if (anchor === normalized) return anchor;
  }
  return null;
}

/**
 * Mode-aware document metadata so the main hosted platform stays consumer-facing
 * (collecting requirements -> getting solutions, with no download/self-hosting pitch)
 * while self-hosted mode clearly identifies the local open-source workspace.
 */
export function buildSiteMetadata(
  config: Pick<PlatformConfig, "appName" | "platformMode"> & { allowReadOnlyPreview?: boolean; appUrl?: string },
): {
  metadataBase?: URL;
  title: string;
  description: string;
  alternates?: { canonical: string };
  robots?: { index: boolean; follow: boolean };
  openGraph: {
    type: "website";
    siteName: string;
    title: string;
    description: string;
    url?: string;
    images: Array<{ url: string; width: number; height: number; alt: string }>;
  };
  twitter: {
    card: "summary_large_image";
    title: string;
    description: string;
    images: string[];
  };
} {
  const robots = config.allowReadOnlyPreview ? { index: false, follow: false } : undefined;
  const isSelfHosted = config.platformMode === "self-hosted";
  const title = isSelfHosted
    ? `${config.appName} — Self-Hosted Requirements Workspace`
    : `${config.appName} — ${site.headline}`;
  const description = isSelfHosted
    ? "Open-source self-hosted workspace for collecting, prioritizing, and fulfilling structured project requirements."
    : site.description;
  let metadataBase: URL | undefined;
  if (config.appUrl) {
    try {
      metadataBase = new URL(config.appUrl);
    } catch {
      metadataBase = undefined;
    }
  }
  const ogImageUrl = metadataBase ? new URL("/og-card.png", metadataBase).toString() : "/og-card.png";

  return {
    ...(metadataBase ? { metadataBase, alternates: { canonical: "/" } } : {}),
    title,
    description,
    ...(robots ? { robots } : {}),
    openGraph: {
      type: "website",
      siteName: config.appName,
      title,
      description,
      ...(config.appUrl ? { url: config.appUrl } : {}),
      images: [{ url: ogImageUrl, width: 1200, height: 630, alt: title }],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [ogImageUrl],
    },
  };
}
