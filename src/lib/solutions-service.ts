/**
 * Proposed solutions, evaluation, discussion, and acceptance service.
 *
 * Key rules:
 * - Any signed-in account holder (other than the requester) with access to an
 *   OPEN/EVALUATING project can propose a solution mapped to its requirements.
 * - Private project access control is enforced strictly (returns 404 on unauthorized access).
 * - Only the original requester can evaluate (SHORTLIST, REQUEST_CHANGES, REJECT, ACCEPT).
 * - Accepting a solution closes the project and marks the winning solution ACCEPTED.
 * - Actual payment/payout execution remains explicitly paused (no external provider calls).
 */

import { loadConfig, type PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canEvaluateSolutions,
  canSubmitSolution,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
  type ProjectStatus,
} from "./entitlements.ts";
import { ConflictError } from "./errors.ts";
import {
  validateCreateSolutionInput,
  validateEvaluateSolutionInput,
  validateSolutionCommentInput,
  validateUpdateSolutionInput,
  type CreateSolutionInput,
  type RequirementCoverageStatus,
  type SolutionEvaluationAction,
  type UpdateSolutionInput,
} from "./validation.ts";

export type SolutionStatus =
  | "SUBMITTED"
  | "SHORTLISTED"
  | "CHANGES_REQUESTED"
  | "ACCEPTED"
  | "REJECTED"
  | "WITHDRAWN";

export interface SolutionRequirementResponseRecord {
  requirementItemId: string;
  status: RequirementCoverageStatus;
  notes?: string | null;
}

export interface SolutionCommentRecord {
  id: string;
  solutionId: string;
  authorId: string;
  body: string;
  createdAt: Date;
}

export interface SolutionRecord {
  id: string;
  projectId: string;
  authorId: string;
  summary: string;
  approach?: string | null;
  deliverableUrl?: string | null;
  repositoryUrl?: string | null;
  deliverableNotes?: string | null;
  status: SolutionStatus;
  createdAt: Date;
  updatedAt: Date;
  responses: SolutionRequirementResponseRecord[];
  comments?: SolutionCommentRecord[];
}

export interface SolutionProjectContext extends ProjectPolicySubject {
  requirementIds: readonly string[];
  invites?: ProjectInviteGrant[];
  hasFundedBounty?: boolean;
}

export interface SolutionRepository {
  listByProject(projectId: string): Promise<SolutionRecord[]>;
  createSolution(data: {
    projectId: string;
    authorId: string;
    input: CreateSolutionInput;
    moveProjectToEvaluating: boolean;
  }): Promise<SolutionRecord>;
  updateSolution(
    solutionId: string,
    data: UpdateSolutionInput & { nextStatus?: SolutionStatus },
  ): Promise<SolutionRecord>;
  evaluateSolution(params: {
    projectId: string;
    solutionId: string;
    nextSolutionStatus: SolutionStatus;
    nextProjectStatus?: ProjectStatus;
    acceptWinner?: boolean;
    comment?: { authorId: string; body: string };
  }): Promise<SolutionRecord>;
  addComment(data: {
    solutionId: string;
    authorId: string;
    body: string;
  }): Promise<SolutionCommentRecord>;
}

export type ListSolutionsOutcome =
  | { ok: true; statusCode: 200; solutions: SolutionRecord[] }
  | { ok: false; statusCode: 401 | 404; error: string };

export type SubmitSolutionOutcome =
  | { ok: true; statusCode: 201; solution: SolutionRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error?: string; errors?: string[] };

export type ReviseSolutionOutcome =
  | { ok: true; statusCode: 200; solution: SolutionRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error?: string; errors?: string[] };

export type EvaluateSolutionOutcome =
  | {
      ok: true;
      statusCode: 200;
      solution: SolutionRecord;
      projectAccepted: boolean;
      bountyPayoutStatus: "NONE" | "PAUSED_PENDING_INTEGRATION";
    }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error?: string; errors?: string[] };

export type AddSolutionCommentOutcome =
  | { ok: true; statusCode: 201; comment: SolutionCommentRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404; error?: string; errors?: string[] };

/**
 * Filters which solutions a viewer may see:
 * - Original requester and Admin see ALL proposed solutions.
 * - Any other authorized viewer sees their own proposed solutions plus the ACCEPTED winner.
 */
export function filterVisibleSolutionsForViewer<T extends Pick<SolutionRecord, "authorId" | "status">>(
  solutions: readonly T[],
  user: EntitlementUser | null | undefined,
  project: Pick<ProjectPolicySubject, "authorId">,
): T[] {
  if (user && (user.id === project.authorId || user.role === "ADMIN")) {
    return [...solutions];
  }
  return solutions.filter(
    (s) => s.status === "ACCEPTED" || Boolean(user && s.authorId === user.id),
  );
}

export async function listProjectSolutions(params: {
  user: EntitlementUser | null | undefined;
  project: SolutionProjectContext | null | undefined;
  config: PlatformConfig;
  repo: Pick<SolutionRepository, "listByProject">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ListSolutionsOutcome> {
  const { user, project, config, repo, inviteToken, now } = params;

  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    if (project.visibility === "PUBLIC" && !user && config.platformMode === "self-hosted" && config.requireAuthToBrowse) {
      return { ok: false, statusCode: 401, error: "Authentication required to browse this workspace." };
    }
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const all = await repo.listByProject(project.id);
  const visible = filterVisibleSolutionsForViewer(all, user, project);
  return { ok: true, statusCode: 200, solutions: visible };
}

export async function submitSolution(params: {
  user: EntitlementUser | null | undefined;
  project: SolutionProjectContext | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  repo: Pick<SolutionRepository, "createSolution">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<SubmitSolutionOutcome> {
  const { user, project, rawBody, config, repo, inviteToken, now } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in with an account to propose a solution." };
  }

  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (user.id === project.authorId) {
    return {
      ok: false,
      statusCode: 403,
      error: "Project requesters cannot submit a proposed solution to their own project.",
    };
  }

  if (project.status !== "OPEN" && project.status !== "EVALUATING") {
    return {
      ok: false,
      statusCode: 409,
      error: `This project is ${project.status} and is no longer accepting proposed solutions.`,
    };
  }

  if (!canSubmitSolution(user, project, config, accessContext)) {
    return { ok: false, statusCode: 403, error: "You do not have permission to propose a solution." };
  }

  const validation = validateCreateSolutionInput(rawBody, project.requirementIds);
  if (!validation.ok) {
    return { ok: false, statusCode: 400, errors: validation.errors };
  }

  try {
    const created = await repo.createSolution({
      projectId: project.id,
      authorId: user.id,
      input: validation.data,
      moveProjectToEvaluating: project.status === "OPEN",
    });

    return { ok: true, statusCode: 201, solution: created };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { ok: false, statusCode: 409, error: err.message };
    }
    throw err;
  }
}

const FALLBACK_SOLUTION_CONFIG: PlatformConfig = loadConfig({ PLATFORM_MODE: "hosted" });

export async function reviseSolution(params: {
  user: EntitlementUser | null | undefined;
  project: SolutionProjectContext | null | undefined;
  solution: SolutionRecord | null | undefined;
  rawBody: unknown;
  repo: Pick<SolutionRepository, "updateSolution">;
  config?: PlatformConfig;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ReviseSolutionOutcome> {
  const { user, project, solution, rawBody, repo, inviteToken, now } = params;
  const config = params.config ?? FALLBACK_SOLUTION_CONFIG;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to update your proposed solution." };
  }
  if (!project || !solution || solution.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Solution not found." };
  }

  // Enforce private project access (revoking an invite immediately blocks revision too).
  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    return { ok: false, statusCode: 404, error: "Solution not found." };
  }

  if (solution.authorId !== user.id) {
    return { ok: false, statusCode: 403, error: "Only the solution author can edit or withdraw this proposal." };
  }
  if (project.status !== "OPEN" && project.status !== "EVALUATING") {
    return { ok: false, statusCode: 409, error: `Cannot modify solutions while project is ${project.status}.` };
  }

  const validation = validateUpdateSolutionInput(rawBody, project.requirementIds);
  if (!validation.ok) {
    return { ok: false, statusCode: 400, errors: validation.errors };
  }

  try {
    if (validation.data.withdraw) {
      if (solution.status === "ACCEPTED" || solution.status === "WITHDRAWN") {
        return { ok: false, statusCode: 409, error: `Cannot withdraw a solution in ${solution.status} state.` };
      }
      const withdrawn = await repo.updateSolution(solution.id, {
        withdraw: true,
        nextStatus: "WITHDRAWN",
      });
      return { ok: true, statusCode: 200, solution: withdrawn };
    }

    if (solution.status !== "SUBMITTED" && solution.status !== "CHANGES_REQUESTED") {
      return {
        ok: false,
        statusCode: 409,
        error: `Cannot revise a solution once it is ${solution.status}.`,
      };
    }

    // Revising a CHANGES_REQUESTED proposal returns it to SUBMITTED for requester re-evaluation.
    const nextStatus: SolutionStatus =
      solution.status === "CHANGES_REQUESTED" ? "SUBMITTED" : solution.status;

    const updated = await repo.updateSolution(solution.id, {
      ...validation.data,
      nextStatus,
    });

    return { ok: true, statusCode: 200, solution: updated };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { ok: false, statusCode: 409, error: err.message };
    }
    throw err;
  }
}

function mapActionToSolutionStatus(action: SolutionEvaluationAction): SolutionStatus {
  switch (action) {
    case "SHORTLIST":
      return "SHORTLISTED";
    case "REQUEST_CHANGES":
      return "CHANGES_REQUESTED";
    case "REJECT":
      return "REJECTED";
    case "ACCEPT":
      return "ACCEPTED";
  }
}

export async function evaluateSolution(params: {
  user: EntitlementUser | null | undefined;
  project: SolutionProjectContext | null | undefined;
  solution: SolutionRecord | null | undefined;
  rawBody: unknown;
  repo: Pick<SolutionRepository, "evaluateSolution">;
  config?: PlatformConfig;
  inviteToken?: string | null;
  now?: Date;
}): Promise<EvaluateSolutionOutcome> {
  const { user, project, solution, rawBody, repo, inviteToken, now } = params;
  const config = params.config ?? FALLBACK_SOLUTION_CONFIG;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to evaluate proposed solutions." };
  }
  if (!project || !solution || solution.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Solution not found." };
  }
  // Never leak existence of PRIVATE projects/solutions to unauthorized callers.
  if (
    project.visibility === "PRIVATE" &&
    !canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })
  ) {
    return { ok: false, statusCode: 404, error: "Solution not found." };
  }
  if (!canEvaluateSolutions(user, project)) {
    return {
      ok: false,
      statusCode: 403,
      error: "Only the original project requester can evaluate or accept proposed solutions.",
    };
  }
  if (project.status !== "OPEN" && project.status !== "EVALUATING") {
    return {
      ok: false,
      statusCode: 409,
      error: `Project is already ${project.status} and cannot be evaluated further.`,
    };
  }
  if (solution.status === "WITHDRAWN") {
    return { ok: false, statusCode: 409, error: "Cannot evaluate a withdrawn solution." };
  }

  const validation = validateEvaluateSolutionInput(rawBody);
  if (!validation.ok) {
    return { ok: false, statusCode: 400, errors: validation.errors };
  }

  const { action, comment } = validation.data;
  const nextSolutionStatus = mapActionToSolutionStatus(action);
  const isAccept = action === "ACCEPT";

  try {
    const updated = await repo.evaluateSolution({
      projectId: project.id,
      solutionId: solution.id,
      nextSolutionStatus,
      nextProjectStatus: isAccept ? "ACCEPTED" : "EVALUATING",
      acceptWinner: isAccept,
      ...(comment ? { comment: { authorId: user.id, body: comment } } : {}),
    });

    // Payment/payout integrations remain explicitly paused: no live transfer is executed here.
    const bountyPayoutStatus =
      isAccept && project.hasFundedBounty ? "PAUSED_PENDING_INTEGRATION" : "NONE";

    return {
      ok: true,
      statusCode: 200,
      solution: updated,
      projectAccepted: isAccept,
      bountyPayoutStatus,
    };
  } catch (err) {
    if (err instanceof ConflictError) {
      return { ok: false, statusCode: 409, error: err.message };
    }
    throw err;
  }
}

export async function addSolutionComment(params: {
  user: EntitlementUser | null | undefined;
  project: SolutionProjectContext | null | undefined;
  solution: SolutionRecord | null | undefined;
  rawBody: unknown;
  config: PlatformConfig;
  repo: Pick<SolutionRepository, "addComment">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<AddSolutionCommentOutcome> {
  const { user, project, solution, rawBody, config, repo, inviteToken, now } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to comment on a proposed solution." };
  }
  if (!project || !solution || solution.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Solution not found." };
  }

  const accessContext = { invites: project.invites ?? [], inviteToken, now };
  if (!canAccessProject(user, project, config, accessContext)) {
    return { ok: false, statusCode: 404, error: "Solution not found." };
  }

  const isParticipant = user.id === project.authorId || user.id === solution.authorId;
  const canCommentAsAdmin = !config.restrictedBeta && user.role === "ADMIN";
  if (!isParticipant && !canCommentAsAdmin) {
    return {
      ok: false,
      statusCode: 403,
      error: "Only the project requester and solution author can comment on this proposal.",
    };
  }

  const validation = validateSolutionCommentInput(rawBody);
  if (!validation.ok) {
    return { ok: false, statusCode: 400, errors: validation.errors };
  }

  const comment = await repo.addComment({
    solutionId: solution.id,
    authorId: user.id,
    body: validation.data.body,
  });

  return { ok: true, statusCode: 201, comment };
}

/**
 * Pure UI helper matching the server rule in `reviseSolution`:
 * authors may revise their own proposal while the project is OPEN or EVALUATING
 * and the proposal is still SUBMITTED or CHANGES_REQUESTED.
 */
export function canAuthorReviseSolution(params: {
  isAuthor: boolean;
  projectStatus: string;
  solutionStatus: SolutionStatus;
}): boolean {
  if (!params.isAuthor) return false;
  if (params.projectStatus !== "OPEN" && params.projectStatus !== "EVALUATING") return false;
  return params.solutionStatus === "SUBMITTED" || params.solutionStatus === "CHANGES_REQUESTED";
}
