/**
 * Client-side draft preservation for Quick-Add Requirements.
 * Saves an unauthenticated user's in-progress requirement brief before
 * redirecting to 1-click SSO, and restores it cleanly on return.
 */

import type { ProjectVisibility } from "./entitlements.ts";
import type { RequirementDraftInput } from "./validation.ts";

export interface StoredRequirementDraft {
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks?: string | null;
  tags: string[];
  visibility: ProjectVisibility;
  bountyAmountCents: number;
  requirements: RequirementDraftInput[];
  savedAt: string;
}

export const DRAFT_STORAGE_KEY = "requirements:pending-draft:v1";

export function saveRequirementDraft(
  draft: Omit<StoredRequirementDraft, "savedAt">,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined" ? window.sessionStorage : undefined,
): void {
  if (!storage) return;
  const payload: StoredRequirementDraft = {
    ...draft,
    savedAt: new Date().toISOString(),
  };
  storage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
}

export function loadRequirementDraft(
  storage: Pick<Storage, "getItem"> | undefined = typeof window !== "undefined" ? window.sessionStorage : undefined,
): StoredRequirementDraft | null {
  if (!storage) return null;
  const raw = storage.getItem(DRAFT_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredRequirementDraft>;
    if (typeof parsed.title !== "string" || !Array.isArray(parsed.requirements)) {
      return null;
    }
    return {
      title: parsed.title,
      description: typeof parsed.description === "string" ? parsed.description : "",
      deliverable: typeof parsed.deliverable === "string" ? parsed.deliverable : "",
      ...(typeof parsed.acceptanceChecks === "string" ? { acceptanceChecks: parsed.acceptanceChecks } : {}),
      tags: Array.isArray(parsed.tags) ? parsed.tags.filter((t): t is string => typeof t === "string") : [],
      visibility: parsed.visibility === "PRIVATE" ? "PRIVATE" : "PUBLIC",
      bountyAmountCents: typeof parsed.bountyAmountCents === "number" ? parsed.bountyAmountCents : 0,
      requirements: parsed.requirements,
      savedAt: typeof parsed.savedAt === "string" ? parsed.savedAt : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export function clearRequirementDraft(
  storage: Pick<Storage, "removeItem"> | undefined = typeof window !== "undefined" ? window.sessionStorage : undefined,
): void {
  if (!storage) return;
  storage.removeItem(DRAFT_STORAGE_KEY);
}

/**
 * Reconciles a restored draft with the signed-in user's actual entitlements.
 * - Preserves visibility (PUBLIC or PRIVATE) for ALL account holders.
 * - If the draft had a paid bounty selected but the signed-in account cannot offer
 *   bounties (e.g., Free account or self-hosted mode), resets bountyAmountCents to 0
 *   so the user is never stuck unable to publish their requirements.
 */
export function reconcileDraftForAccount(
  draft: StoredRequirementDraft,
  options: { isAuthenticated: boolean; canOfferBounty: boolean },
): { draft: StoredRequirementDraft; bountyResetNotice: string | null } {
  if (options.isAuthenticated && !options.canOfferBounty && draft.bountyAmountCents > 0) {
    return {
      draft: {
        ...draft,
        bountyAmountCents: 0,
      },
      bountyResetNotice:
        "Paid reward was reset to $0 because offering a reward requires a paid Official Account. Your requirements and privacy setting are preserved and ready to publish.",
    };
  }

  return { draft, bountyResetNotice: null };
}

/**
 * Pure helper for the Quick-Add Composer: appends any pending text left in the
 * requirement input field when the user clicks Publish without pressing Enter first.
 */
export function flushPendingRequirement(
  requirements: readonly RequirementDraftInput[],
  pendingTitle: string,
): RequirementDraftInput[] {
  const trimmed = pendingTitle.trim();
  if (trimmed.length < 3) return [...requirements];
  return [...requirements, { title: trimmed, priority: "MUST_HAVE" }];
}

/**
 * Pure keyboard reorder helper for itemized requirements lists.
 */
export function reorderRequirements(
  requirements: readonly RequirementDraftInput[],
  index: number,
  direction: -1 | 1,
): RequirementDraftInput[] {
  const target = index + direction;
  if (index < 0 || index >= requirements.length || target < 0 || target >= requirements.length) {
    return [...requirements];
  }
  const next = [...requirements];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved);
  return next;
}

export type RequirementListFocusAction = "toggle" | "move-up" | "move-down" | "remove";

export type RequirementFocusTarget =
  | { kind: "input" }
  | { kind: "button"; control: "toggle" | "move-up" | "move-down" | "remove"; index: number };

/**
 * Pure focus-restoration target resolver for itemized requirement list actions
 * (including top/bottom reorder boundaries where Up/Down becomes disabled, and
 * removal of middle, last, or final remaining items).
 */
export function resolveRequirementFocusTarget(
  action: RequirementListFocusAction,
  targetIndex: number,
  nextLength: number,
): RequirementFocusTarget {
  if (nextLength <= 0) {
    return { kind: "input" };
  }
  const clamped = Math.max(0, Math.min(targetIndex, nextLength - 1));

  if (action === "toggle") {
    return { kind: "button", control: "toggle", index: clamped };
  }
  if (action === "move-up") {
    if (clamped > 0) return { kind: "button", control: "move-up", index: clamped };
    return nextLength > 1
      ? { kind: "button", control: "move-down", index: 0 }
      : { kind: "button", control: "toggle", index: 0 };
  }
  if (action === "move-down") {
    if (clamped < nextLength - 1) return { kind: "button", control: "move-down", index: clamped };
    return nextLength > 1
      ? { kind: "button", control: "move-up", index: clamped }
      : { kind: "button", control: "toggle", index: clamped };
  }
  return { kind: "button", control: "remove", index: clamped };
}

export interface EmptyComposerState {
  activeTemplate: null;
  title: string;
  description: string;
  deliverable: string;
  tagsText: string;
  visibility: ProjectVisibility;
  bountyDollars: number;
  requirements: RequirementDraftInput[];
  newReqTitle: string;
}

export function createEmptyComposerState(): EmptyComposerState {
  return {
    activeTemplate: null,
    title: "",
    description: "",
    deliverable: "",
    tagsText: "",
    visibility: "PUBLIC",
    bountyDollars: 0,
    requirements: [],
    newReqTitle: "",
  };
}

export function buildPublishedProjectPath(slug: string): string {
  return `/projects/${encodeURIComponent(slug)}`;
}

export function shouldAllowComposerSubmit(params: {
  submitting: boolean;
  hasCreatedResult: boolean;
}): boolean {
  return !params.submitting && !params.hasCreatedResult;
}

export function shouldAutoNavigateAfterPublish(result: {
  slug: string;
  checkoutUrl?: string | null;
}): boolean {
  return result.slug.trim().length > 0 && !result.checkoutUrl;
}

/**
 * Pure payload builder for ProjectEditForm:
 * Omits `requirements` when the project already has submitted solutions so authors
 * can still edit title, description, deliverable, tags, and PUBLIC <-> PRIVATE
 * visibility without hitting the server's 409 destructive-requirement-replacement guard.
 */
export function buildProjectEditPayload(params: {
  title: string;
  description: string;
  deliverable: string;
  tagsText: string;
  visibility: ProjectVisibility;
  requirements: readonly RequirementDraftInput[];
  newReqTitle: string;
  hasSubmittedSolutions: boolean;
}): {
  title: string;
  description: string;
  deliverable: string;
  tags: string[];
  visibility: ProjectVisibility;
  requirements?: RequirementDraftInput[];
} {
  const tags = params.tagsText
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);

  const base = {
    title: params.title,
    description: params.description,
    deliverable: params.deliverable,
    tags,
    visibility: params.visibility,
  };

  if (params.hasSubmittedSolutions) {
    return base;
  }

  return {
    ...base,
    requirements: flushPendingRequirement(params.requirements, params.newReqTitle),
  };
}
