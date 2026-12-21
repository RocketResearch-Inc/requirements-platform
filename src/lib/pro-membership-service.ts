/**
 * Pure domain services for per-user Feed preferences and Pro Membership utilities.
 *
 * Product & Integrity guarantees:
 * - Core participation stays free for all accounts (public/private projects, equal
 *   1-account = 1-vote ranking, starring, service pledges, proposing/earning on solutions).
 * - Pro Membership unlocks non-manipulative utilities:
 *   1. Saved multi-tag & keyword feed filters
 *   2. Authorized starred watchlist JSON export (strictly excludes revoked/expired private specs)
 *   3. Pinned public requester-accepted solution showcase (never private, never buyable)
 *   4. Optional transparent `Pro Supporter` badge toggle (distinct from earned completion counts)
 *   5. Clearly labeled, bounded Sponsored/Featured placement window (max 1 active / 7 days,
 *      strictly separate from organic votes — never alters voteWeight or voteCount).
 * - Live billing, checkout, webhooks, and pricing commitments remain disabled/unavailable;
 *   error messages state this honestly without inventing final prices.
 */

import {
  selectVisibleStarredProjects,
  type AccountStarredRecord,
} from "./account-summary.ts";
import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canFeatureProject,
  canUseProFeatures,
  isProMemberActive,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";
import { parseTagsInput } from "./validation.ts";

export const MAX_SAVED_FILTERS_PER_USER = 20;
export const MAX_FEATURED_DAYS = 7;
export const PRO_UPGRADE_UNAVAILABLE_MESSAGE =
  "This utility requires an active Pro Membership. Live membership upgrades and billing are currently unavailable while pricing and payment policies are finalized.";

const ALLOWED_FILTER_SORTS = new Set(["trending", "top", "newest", "rewards"]);

export interface SavedFilterRecord {
  id: string;
  userId: string;
  name: string;
  query: string | null;
  tags: string[];
  sort: string;
  createdAt: Date;
}

export interface UserPreferencesRecord {
  feedInstructionsDismissedAt: Date | null;
  showProBadge: boolean;
}

export interface UserPreferencesRepository {
  updatePreferences(
    userId: string,
    data: { feedInstructionsDismissedAt?: Date | null; showProBadge?: boolean },
  ): Promise<UserPreferencesRecord>;
}

export interface SavedFilterRepository {
  listByUser(userId: string): Promise<SavedFilterRecord[]>;
  countByUser(userId: string): Promise<number>;
  createFilter(data: {
    userId: string;
    name: string;
    query: string | null;
    tags: string[];
    sort: string;
  }): Promise<SavedFilterRecord>;
  deleteOwnedFilter(filterId: string, userId: string): Promise<boolean>;
}

export interface PinnedSolutionCandidate {
  id: string;
  authorId: string;
  status: string;
  summary: string;
  project: {
    slug: string;
    title: string;
    visibility: "PUBLIC" | "PRIVATE";
  };
}

export interface PinnedSolutionRepository {
  findSolutionById(solutionId: string): Promise<PinnedSolutionCandidate | null>;
  setPinnedSolution(userId: string, solutionId: string | null): Promise<void>;
}

export interface FeaturedProjectContext extends ProjectPolicySubject {
  slug: string;
  featuredUntil: Date | null;
  invites?: ProjectInviteGrant[];
}

export interface FeaturedProjectRepository {
  countActiveFeaturedByUser(userId: string, excludeProjectId: string, now: Date): Promise<number>;
  setFeaturedUntil(projectId: string, featuredUntil: Date | null): Promise<{ id: string; featuredUntil: Date | null } | null>;
}

export async function updateUserPreferences(params: {
  user: EntitlementUser | null;
  rawBody: unknown;
  repo: UserPreferencesRepository;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; preferences: UserPreferencesRecord }
  | { ok: false; statusCode: 400 | 401 | 403; error: string }
> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in to update account preferences." };
  }
  if (!params.rawBody || typeof params.rawBody !== "object") {
    return { ok: false, statusCode: 400, error: "Preferences payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  const patch: { feedInstructionsDismissedAt?: Date | null; showProBadge?: boolean } = {};
  const now = params.now ?? new Date();

  if (input.feedInstructionsDismissed !== undefined) {
    if (typeof input.feedInstructionsDismissed !== "boolean") {
      return { ok: false, statusCode: 400, error: "feedInstructionsDismissed must be a boolean." };
    }
    patch.feedInstructionsDismissedAt = input.feedInstructionsDismissed ? now : null;
  }

  if (input.showProBadge !== undefined) {
    if (typeof input.showProBadge !== "boolean") {
      return { ok: false, statusCode: 400, error: "showProBadge must be a boolean." };
    }
    if (!canUseProFeatures(params.user)) {
      return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
    }
    patch.showProBadge = input.showProBadge;
  }

  if (patch.feedInstructionsDismissedAt === undefined && patch.showProBadge === undefined) {
    return { ok: false, statusCode: 400, error: "No valid preference fields provided." };
  }

  const preferences = await params.repo.updatePreferences(params.user.id, patch);
  return { ok: true, statusCode: 200, preferences };
}

export { buildSavedFilterHref } from "./feed-query.ts";

export async function listSavedFilters(params: {
  user: EntitlementUser | null;
  repo: Pick<SavedFilterRepository, "listByUser">;
}): Promise<
  | { ok: true; statusCode: 200; filters: SavedFilterRecord[] }
  | { ok: false; statusCode: 401 | 403; error: string }
> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (!canUseProFeatures(params.user)) {
    return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
  }
  const filters = await params.repo.listByUser(params.user.id);
  return { ok: true, statusCode: 200, filters };
}

export async function createSavedFilter(params: {
  user: EntitlementUser | null;
  rawBody: unknown;
  repo: Pick<SavedFilterRepository, "countByUser" | "createFilter">;
}): Promise<
  | { ok: true; statusCode: 201; filter: SavedFilterRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 409; error: string }
> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (!canUseProFeatures(params.user)) {
    return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
  }
  if (!params.rawBody || typeof params.rawBody !== "object") {
    return { ok: false, statusCode: 400, error: "Saved filter payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (name.length < 2 || name.length > 60) {
    return { ok: false, statusCode: 400, error: "Filter name must be between 2 and 60 characters." };
  }

  const rawQuery = typeof input.query === "string" ? input.query.trim() : "";
  if (rawQuery.length > 120) {
    return { ok: false, statusCode: 400, error: "Search query must be 120 characters or fewer." };
  }
  const query = rawQuery.length > 0 ? rawQuery : null;

  const tags = parseTagsInput(
    Array.isArray(input.tags)
      ? input.tags.filter((t): t is string => typeof t === "string").join(",")
      : typeof input.tags === "string"
        ? input.tags
        : "",
  );

  if (!query && tags.length === 0) {
    return { ok: false, statusCode: 400, error: "Provide at least one tag or a search query for the saved filter." };
  }

  const rawSort = typeof input.sort === "string" ? input.sort.trim().toLowerCase() : "trending";
  if (!ALLOWED_FILTER_SORTS.has(rawSort)) {
    return { ok: false, statusCode: 400, error: "Invalid sort order." };
  }

  const existingCount = await params.repo.countByUser(params.user.id);
  if (existingCount >= MAX_SAVED_FILTERS_PER_USER) {
    return {
      ok: false,
      statusCode: 409,
      error: `You can keep up to ${MAX_SAVED_FILTERS_PER_USER} saved filters.`,
    };
  }

  const filter = await params.repo.createFilter({
    userId: params.user.id,
    name,
    query,
    tags,
    sort: rawSort,
  });
  return { ok: true, statusCode: 201, filter };
}

export async function deleteSavedFilter(params: {
  user: EntitlementUser | null;
  filterId: string;
  repo: Pick<SavedFilterRepository, "deleteOwnedFilter">;
}): Promise<
  | { ok: true; statusCode: 200; deletedId: string }
  | { ok: false; statusCode: 401 | 403 | 404; error: string }
> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (!canUseProFeatures(params.user)) {
    return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
  }
  const deleted = await params.repo.deleteOwnedFilter(params.filterId, params.user.id);
  if (!deleted) {
    return { ok: false, statusCode: 404, error: "Saved filter not found." };
  }
  return { ok: true, statusCode: 200, deletedId: params.filterId };
}

export function buildAuthorizedWatchlistExport(params: {
  user: EntitlementUser | null;
  stars: readonly AccountStarredRecord[];
  config: PlatformConfig;
  now?: Date;
}):
  | {
      ok: true;
      statusCode: 200;
      payload: {
        exportedAt: string;
        accountEmail: string;
        itemCount: number;
        items: Array<{
          slug: string;
          title: string;
          visibility: "PUBLIC" | "PRIVATE";
          status: string;
          voteCount: number;
          url: string;
        }>;
      };
    }
  | { ok: false; statusCode: 401 | 403; error: string } {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (!canUseProFeatures(params.user)) {
    return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
  }

  const now = params.now ?? new Date();
  // Strictly filter out revoked or expired private projects so private metadata never leaks.
  const visible = selectVisibleStarredProjects(params.stars, params.user, params.config, now);
  return {
    ok: true,
    statusCode: 200,
    payload: {
      exportedAt: now.toISOString(),
      accountEmail: params.user.email,
      itemCount: visible.length,
      items: visible.map((st) => ({
        slug: st.project.slug,
        title: st.project.title,
        visibility: st.project.visibility,
        status: st.project.status,
        voteCount: st.project.voteCount,
        url: `${params.config.appUrl}/projects/${encodeURIComponent(st.project.slug)}`,
      })),
    },
  };
}

export async function updatePinnedPublicSolution(params: {
  user: EntitlementUser | null;
  rawBody: unknown;
  repo: PinnedSolutionRepository;
}): Promise<
  | { ok: true; statusCode: 200; pinnedSolutionId: string | null }
  | { ok: false; statusCode: 400 | 401 | 403 | 404; error: string }
> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (!canUseProFeatures(params.user)) {
    return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
  }
  if (!params.rawBody || typeof params.rawBody !== "object") {
    return { ok: false, statusCode: 400, error: "Payload must be a JSON object." };
  }

  const input = params.rawBody as Record<string, unknown>;
  if (input.solutionId === null || input.solutionId === "") {
    await params.repo.setPinnedSolution(params.user.id, null);
    return { ok: true, statusCode: 200, pinnedSolutionId: null };
  }

  if (typeof input.solutionId !== "string" || input.solutionId.trim().length < 2) {
    return { ok: false, statusCode: 400, error: "solutionId must be a valid ID or null." };
  }

  const solutionId = input.solutionId.trim();
  const candidate = await params.repo.findSolutionById(solutionId);
  if (!candidate || candidate.authorId !== params.user.id) {
    return { ok: false, statusCode: 404, error: "Accepted public solution not found." };
  }
  if (candidate.status !== "ACCEPTED" || candidate.project.visibility !== "PUBLIC") {
    return {
      ok: false,
      statusCode: 400,
      error: "Only your own requester-accepted solutions on PUBLIC projects can be pinned.",
    };
  }

  await params.repo.setPinnedSolution(params.user.id, candidate.id);
  return { ok: true, statusCode: 200, pinnedSolutionId: candidate.id };
}

/**
 * Display guard ensuring a pinned showcase only appears if the member still holds
 * active Pro status AND the solution remains ACCEPTED on a PUBLIC project.
 */
export function resolveVisiblePinnedSolution(
  owner: Pick<
    EntitlementUser,
    "id" | "accountTier" | "hasActiveOfficialSubscription" | "hasActiveProSubscription" | "pinnedSolutionId"
  > | null | undefined,
  candidate: PinnedSolutionCandidate | null | undefined,
): PinnedSolutionCandidate | null {
  if (!owner || !isProMemberActive(owner) || !candidate) return null;
  if (candidate.id !== owner.pinnedSolutionId || candidate.authorId !== owner.id) return null;
  if (candidate.status !== "ACCEPTED" || candidate.project.visibility !== "PUBLIC") return null;
  return candidate;
}

export function shouldDisplayProSupporterBadge(
  owner: Pick<EntitlementUser, "accountTier" | "hasActiveOfficialSubscription" | "hasActiveProSubscription" | "showProBadge">,
): boolean {
  return isProMemberActive(owner) && owner.showProBadge !== false;
}

export async function toggleProjectFeaturedPlacement(params: {
  user: EntitlementUser | null;
  project: FeaturedProjectContext | null;
  rawBody: unknown;
  config: PlatformConfig;
  repo: FeaturedProjectRepository;
  now?: Date;
}): Promise<
  | { ok: true; statusCode: 200; featuredUntil: Date | null }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string }
> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in required." };
  }
  if (!params.project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const now = params.now ?? new Date();
  if (
    params.project.visibility === "PRIVATE" &&
    !canAccessProject(params.user, params.project, params.config, { invites: params.project.invites ?? [], now })
  ) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (params.user.id !== params.project.authorId) {
    return { ok: false, statusCode: 403, error: "Only the project owner can manage featured placement." };
  }

  if (!canUseProFeatures(params.user)) {
    return { ok: false, statusCode: 403, error: PRO_UPGRADE_UNAVAILABLE_MESSAGE };
  }

  if (!params.rawBody || typeof params.rawBody !== "object") {
    return { ok: false, statusCode: 400, error: "Payload must be a JSON object." };
  }
  const input = params.rawBody as Record<string, unknown>;
  if (typeof input.featured !== "boolean") {
    return { ok: false, statusCode: 400, error: "featured must be a boolean." };
  }

  if (!input.featured) {
    const cleared = await params.repo.setFeaturedUntil(params.project.id, null);
    if (!cleared) return { ok: false, statusCode: 404, error: "Project not found." };
    return { ok: true, statusCode: 200, featuredUntil: cleared.featuredUntil };
  }

  if (!canFeatureProject(params.user, params.project, params.config)) {
    return {
      ok: false,
      statusCode: 400,
      error: "Only PUBLIC, OPEN or EVALUATING projects in hosted mode can use clearly labeled sponsored placement.",
    };
  }

  if (params.project.featuredUntil && params.project.featuredUntil > now) {
    return { ok: true, statusCode: 200, featuredUntil: params.project.featuredUntil };
  }

  const otherActive = await params.repo.countActiveFeaturedByUser(params.user.id, params.project.id, now);
  if (otherActive >= 1) {
    return {
      ok: false,
      statusCode: 409,
      error: "You already have 1 active featured project. Remove its featured placement first.",
    };
  }

  const featuredUntil = new Date(now.getTime() + MAX_FEATURED_DAYS * 24 * 60 * 60 * 1000);
  const updated = await params.repo.setFeaturedUntil(params.project.id, featuredUntil);
  if (!updated) {
    return { ok: false, statusCode: 409, error: "The project changed before its featured placement could be saved." };
  }
  return { ok: true, statusCode: 200, featuredUntil: updated.featuredUntil };
}
