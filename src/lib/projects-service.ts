/**
 * Pure, repository-injected project creation service.
 * Keeps POST /api/projects thin and enables thorough offline testing of:
 * - Account-only gating for adding requirements (public & private)
 * - Official-Account-only gating for paid bounties
 * - Safe DRAFT -> OPEN transitions and rollback when bounty funding fails
 */

import { randomBytes } from "node:crypto";
import type { BillingProvider } from "./billing/types.ts";
import { loadConfig, type PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canManageOwnedResource,
  canCreatePrivateProject,
  canCreateProject,
  canOfferBounty,
  canSubmitSolution,
  canVoteOnProject,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectStatus,
  type ProjectVisibility,
} from "./entitlements.ts";
import { ConflictError } from "./errors.ts";
import {
  slugifyProjectTitle,
  validateCreateProjectInput,
  validateUpdateProjectInput,
  type RequirementDraftInput,
  type UpdateProjectInput,
} from "./validation.ts";

export interface CreatedProjectRecord {
  id: string;
  slug: string;
  authorId: string;
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks?: string | null;
  tags: string[];
  visibility: ProjectVisibility;
  status: ProjectStatus;
  requirements: Array<{
    order: number;
    title: string;
    details?: string | null;
    priority: "MUST_HAVE" | "NICE_TO_HAVE";
  }>;
}

export interface CreatedBountyRecord {
  id: string;
  projectId: string;
  amountCents: number;
  platformFeeCents: number;
  currency: string;
  status: "UNFUNDED" | "FUNDED" | "RELEASED" | "REFUNDED" | "DISPUTED";
  provider: "MOCK" | "STRIPE";
  externalPaymentIntentId: string | null;
  fundedAt: Date | null;
}

export interface ProjectCreateRepository {
  createProject(data: {
    slug: string;
    authorId: string;
    title: string;
    description: string;
    deliverable: string;
    acceptanceChecks?: string | null;
    tags: string[];
    visibility: ProjectVisibility;
    status: ProjectStatus;
    requirements: RequirementDraftInput[];
  }): Promise<CreatedProjectRecord>;
  updateProjectStatus(projectId: string, status: ProjectStatus): Promise<CreatedProjectRecord>;
  deleteProject(projectId: string): Promise<void>;
  createBounty(data: {
    projectId: string;
    amountCents: number;
    platformFeeCents: number;
    currency: string;
    status: "UNFUNDED" | "FUNDED";
    provider: "MOCK" | "STRIPE";
    externalPaymentIntentId: string;
    fundedAt: Date | null;
  }): Promise<CreatedBountyRecord>;
}

export type CreateProjectOutcome =
  | {
      ok: true;
      statusCode: 201;
      project: CreatedProjectRecord;
      bounty?: CreatedBountyRecord;
      checkoutUrl?: string | null;
    }
  | {
      ok: false;
      statusCode: 400 | 401 | 403 | 502;
      error?: string;
      errors?: string[];
    };

export async function createProjectWithRequirements(params: {
  user: EntitlementUser | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  billing: BillingProvider;
  repo: ProjectCreateRepository;
  slugSuffix?: string;
}): Promise<CreateProjectOutcome> {
  const { user, rawBody, config, billing, repo } = params;

  // Adding requirements (public or private) requires only an account.
  if (!user || !canCreateProject(user)) {
    return {
      ok: false,
      statusCode: 401,
      error: "Sign in with an account to publish requirements.",
    };
  }

  const validation = validateCreateProjectInput(rawBody);
  if (!validation.ok) {
    return {
      ok: false,
      statusCode: 400,
      errors: validation.errors,
    };
  }

  const input = validation.data;

  // Privacy settings are available to ALL account holders without a paid upgrade.
  if (input.visibility === "PRIVATE" && !canCreatePrivateProject(user)) {
    return {
      ok: false,
      statusCode: 403,
      error: "Unable to create private project.",
    };
  }

  // ONLY offering a price / paid bounty requires a paid Official Account.
  if (input.bountyAmountCents > 0 && !canOfferBounty(user, config)) {
    return {
      ok: false,
      statusCode: 403,
      error:
        "Offering a paid price/bounty is limited to users paying for an Official Account on the hosted platform.",
    };
  }

  const suffix = params.slugSuffix ?? randomBytes(3).toString("hex");
  const slug = slugifyProjectTitle(input.title, suffix);
  const hasBounty = input.bountyAmountCents > 0;

  // Paid bounty projects start as DRAFT until funding succeeds (instant in mock mode, webhook in Stripe mode).
  const initialStatus: ProjectStatus = hasBounty ? "DRAFT" : "OPEN";

  const created = await repo.createProject({
    slug,
    authorId: user.id,
    title: input.title,
    description: input.description,
    deliverable: input.deliverable,
    ...(input.acceptanceChecks !== undefined ? { acceptanceChecks: input.acceptanceChecks } : {}),
    tags: input.tags,
    visibility: input.visibility,
    status: initialStatus,
    requirements: input.requirements,
  });

  if (!hasBounty) {
    return {
      ok: true,
      statusCode: 201,
      project: created,
    };
  }

  try {
    const funded = await billing.fundBounty({
      projectId: created.id,
      requesterId: user.id,
      amountCents: input.bountyAmountCents,
    });

    const isFunded = funded.status === "FUNDED";
    const bounty = await repo.createBounty({
      projectId: created.id,
      amountCents: funded.amountCents,
      platformFeeCents: funded.platformFeeCents,
      currency: funded.currency,
      status: isFunded ? "FUNDED" : "UNFUNDED",
      provider: billing.mode === "stripe" ? "STRIPE" : "MOCK",
      externalPaymentIntentId: funded.externalPaymentIntentId,
      fundedAt: isFunded ? new Date() : null,
    });

    const finalProject = isFunded
      ? await repo.updateProjectStatus(created.id, "OPEN")
      : created;

    return {
      ok: true,
      statusCode: 201,
      project: finalProject,
      bounty,
      checkoutUrl: funded.checkoutUrl ?? null,
    };
  } catch (err) {
    // Roll back draft project so failed billing calls never leave orphaned records.
    await repo.deleteProject(created.id).catch(() => undefined);
    const message = err instanceof Error ? err.message : "Failed to initialize bounty funding.";
    return {
      ok: false,
      statusCode: 502,
      error: `Could not initialize bounty funding: ${message}`,
    };
  }
}

export interface ProjectDetailSubject extends CreatedProjectRecord {
  voteCount: number;
  acceptedSolutionAuthorId?: string | null;
  invites?: ProjectInviteGrant[];
}

export interface ProjectDetailPermissions {
  canEdit: boolean;
  canManageInvites: boolean;
  canVote: boolean;
  canSubmitSolution: boolean;
}

export type GetProjectDetailOutcome<T extends ProjectDetailSubject> =
  | {
      ok: true;
      statusCode: 200;
      project: Omit<T, "invites">;
      permissions: ProjectDetailPermissions;
    }
  | {
      ok: false;
      statusCode: 401 | 404;
      error: string;
    };

/**
 * Enforces strict access control for reading a project detail page/API.
 * Unauthorized requests for PRIVATE projects return 404 so private slugs are never leaked.
 */
export function resolveProjectDetailAccess<T extends ProjectDetailSubject>(params: {
  user: EntitlementUser | null | undefined;
  project: T | null | undefined;
  config: PlatformConfig;
  inviteToken?: string | null;
  now?: Date;
}): GetProjectDetailOutcome<T> {
  const { user, project, config, inviteToken, now } = params;

  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = {
    invites: project.invites ?? [],
    inviteToken,
    now,
  };

  if (!canAccessProject(user, project, config, accessContext)) {
    if (project.visibility === "PUBLIC" && !user && config.requireAuthToBrowse) {
      return { ok: false, statusCode: 401, error: "Authentication required to browse this workspace." };
    }
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const canManage = canManageOwnedResource(user, project.authorId, config);
  // Strip raw invite tokens from public/non-author responses.
  const { invites: _strippedInvites, ...safeProject } = project;

  return {
    ok: true,
    statusCode: 200,
    project: safeProject,
    permissions: {
      canEdit: canManage && project.status !== "ACCEPTED" && project.status !== "CANCELLED",
      canManageInvites: canManage && project.visibility === "PRIVATE",
      canVote: canVoteOnProject(user, project),
      canSubmitSolution: canSubmitSolution(user, project, config, accessContext),
    },
  };
}

export interface EditableProjectRecord extends CreatedProjectRecord {
  invites?: ProjectInviteGrant[];
  hasSolutions?: boolean;
}

export interface ProjectUpdateRepository {
  updateProject(
    projectId: string,
    data: UpdateProjectInput & { featuredUntil?: null },
  ): Promise<CreatedProjectRecord>;
}

export type UpdateProjectOutcome =
  | { ok: true; statusCode: 200; project: CreatedProjectRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error?: string; errors?: string[] };

const FALLBACK_UPDATE_CONFIG: PlatformConfig = loadConfig({ PLATFORM_MODE: "hosted" });

/**
 * Allows the project author (or an admin outside restricted beta) to update description, deliverable,
 * structured requirements, tags, and PUBLIC/PRIVATE visibility.
 * - Privacy remains available to ALL account holders without a paid upgrade.
 * - Unauthorized requests against PRIVATE projects return 404 (no slug leak).
 * - Replacing requirements is blocked once solutions have been submitted to
 *   preserve SolutionRequirementResponse integrity.
 */
export async function updateProjectWithRequirements(params: {
  user: EntitlementUser | null | undefined;
  existingProject: EditableProjectRecord | null | undefined;
  rawBody: unknown;
  repo: ProjectUpdateRepository;
  config?: PlatformConfig;
}): Promise<UpdateProjectOutcome> {
  const { user, existingProject, rawBody, repo } = params;
  const config = params.config ?? FALLBACK_UPDATE_CONFIG;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to edit this project." };
  }

  if (!existingProject) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (!canManageOwnedResource(user, existingProject.authorId, config)) {
    if (
      existingProject.visibility === "PRIVATE" &&
      !canAccessProject(user, existingProject, config, { invites: existingProject.invites ?? [] })
    ) {
      return { ok: false, statusCode: 404, error: "Project not found." };
    }
    return { ok: false, statusCode: 403, error: "Only the project author can edit these requirements." };
  }

  if (existingProject.status === "ACCEPTED" || existingProject.status === "CANCELLED") {
    return {
      ok: false,
      statusCode: 409,
      error: `Cannot edit a project once it is ${existingProject.status}.`,
    };
  }

  const validation = validateUpdateProjectInput(rawBody);
  if (!validation.ok) {
    return { ok: false, statusCode: 400, errors: validation.errors };
  }

  if (validation.data.requirements && existingProject.hasSolutions) {
    return {
      ok: false,
      statusCode: 409,
      error:
        "Cannot replace requirement items after proposed solutions have been submitted. You can still update the title, description, deliverable, tags, or visibility.",
    };
  }

  if (validation.data.visibility === "PRIVATE" && !canCreatePrivateProject(user)) {
    return { ok: false, statusCode: 403, error: "Unable to set project visibility to private." };
  }

  try {
    const updated = await repo.updateProject(existingProject.id, {
      ...validation.data,
      ...(validation.data.visibility === "PRIVATE" ? { featuredUntil: null } : {}),
    });
    return { ok: true, statusCode: 200, project: updated };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { ok: false, statusCode: 409, error: err.message };
    }
    throw err;
  }
}
