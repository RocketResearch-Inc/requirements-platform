/**
 * Input validation, slugification, and safe SSO redirect checks.
 * Zero external dependencies so core validation is unit-testable immediately.
 */

import type { ProjectVisibility } from "./entitlements.ts";

export type RequirementPriority = "MUST_HAVE" | "NICE_TO_HAVE";

export interface RequirementDraftInput {
  title: string;
  details?: string;
  priority: RequirementPriority;
}

export interface CreateProjectInput {
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks?: string | null;
  tags: string[];
  visibility: ProjectVisibility;
  bountyAmountCents: number;
  requirements: RequirementDraftInput[];
}

export type ValidationResult<T> =
  | { ok: true; data: T }
  | { ok: false; errors: string[] };

const MAX_TITLE_LEN = 140;
const MAX_DESC_LEN = 10_000;
const MAX_DELIVERABLE_LEN = 2_000;
const MAX_ACCEPTANCE_CHECKS_LEN = 4_000;
const MAX_REQUIREMENTS = 50;
const MAX_BOUNTY_CENTS = 10_000_000; // $100,000 safety cap for v1

export function validateCreateProjectInput(raw: unknown): ValidationResult<CreateProjectInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Request payload must be a JSON object."] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];

  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (title.length < 4) {
    errors.push("Project title must be at least 4 characters.");
  } else if (title.length > MAX_TITLE_LEN) {
    errors.push(`Project title must be at most ${MAX_TITLE_LEN} characters.`);
  }

  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (description.length < 10) {
    errors.push("Project description must be at least 10 characters.");
  } else if (description.length > MAX_DESC_LEN) {
    errors.push(`Project description must be at most ${MAX_DESC_LEN} characters.`);
  }

  const deliverable = typeof input.deliverable === "string" ? input.deliverable.trim() : "";
  if (deliverable.length < 4) {
    errors.push("Desired deliverable must be at least 4 characters.");
  } else if (deliverable.length > MAX_DELIVERABLE_LEN) {
    errors.push(`Desired deliverable must be at most ${MAX_DELIVERABLE_LEN} characters.`);
  }

  let acceptanceChecks: string | null = null;
  if (input.acceptanceChecks !== undefined && input.acceptanceChecks !== null && input.acceptanceChecks !== "") {
    if (typeof input.acceptanceChecks !== "string") {
      errors.push("Acceptance checks must be text.");
    } else {
      const cleaned = input.acceptanceChecks.replace(/\0/g, "").trim();
      if (/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(input.acceptanceChecks) ||
          cleaned.split(/\r?\n/).length > 50) {
        errors.push("Use up to 50 lines of acceptance checks without control characters.");
      } else if (cleaned.length > MAX_ACCEPTANCE_CHECKS_LEN) {
        errors.push(`Acceptance checks must be at most ${MAX_ACCEPTANCE_CHECKS_LEN} characters.`);
      } else {
        acceptanceChecks = cleaned || null;
      }
    }
  }

  // Visibility defaults to PUBLIC; both PUBLIC and PRIVATE are valid for any account holder.
  const rawVis = typeof input.visibility === "string" ? input.visibility.toUpperCase() : "PUBLIC";
  if (rawVis !== "PUBLIC" && rawVis !== "PRIVATE") {
    errors.push('Visibility must be "PUBLIC" or "PRIVATE".');
  }
  const visibility: ProjectVisibility = rawVis === "PRIVATE" ? "PRIVATE" : "PUBLIC";

  // Optional bounty (in integer cents). Entitlement check for Official Account happens in entitlements.ts.
  let bountyAmountCents = 0;
  if (input.bountyAmountCents !== undefined && input.bountyAmountCents !== null) {
    if (
      typeof input.bountyAmountCents !== "number" ||
      !Number.isInteger(input.bountyAmountCents) ||
      input.bountyAmountCents < 0 ||
      input.bountyAmountCents > MAX_BOUNTY_CENTS
    ) {
      errors.push(`Bounty amount must be an integer between 0 and ${MAX_BOUNTY_CENTS} cents.`);
    } else {
      bountyAmountCents = input.bountyAmountCents;
    }
  }

  // Tags
  const rawTags = Array.isArray(input.tags) ? input.tags : [];
  const tags = Array.from(
    new Set(
      rawTags
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9-]/g, ""))
        .filter((t) => t.length > 0 && t.length <= 32),
    ),
  ).slice(0, 8);

  // Requirements list
  const rawReqs = Array.isArray(input.requirements) ? input.requirements : [];
  const requirements: RequirementDraftInput[] = [];
  if (rawReqs.length === 0) {
    errors.push("Add at least one requirement item.");
  } else if (rawReqs.length > MAX_REQUIREMENTS) {
    errors.push(`At most ${MAX_REQUIREMENTS} requirement items are allowed.`);
  } else {
    rawReqs.forEach((item, index) => {
      if (!item || typeof item !== "object") {
        errors.push(`Requirement #${index + 1} is invalid.`);
        return;
      }
      const rec = item as Record<string, unknown>;
      const reqTitle = typeof rec.title === "string" ? rec.title.trim() : "";
      const reqDetails = typeof rec.details === "string" ? rec.details.trim() : undefined;
      const rawPriority = typeof rec.priority === "string" ? rec.priority.toUpperCase() : "MUST_HAVE";
      if (reqTitle.length < 3) {
        errors.push(`Requirement #${index + 1} title must be at least 3 characters.`);
        return;
      }
      if (rawPriority !== "MUST_HAVE" && rawPriority !== "NICE_TO_HAVE") {
        errors.push(`Requirement #${index + 1} priority must be MUST_HAVE or NICE_TO_HAVE.`);
        return;
      }
      requirements.push({
        title: reqTitle.slice(0, 300),
        details: reqDetails ? reqDetails.slice(0, 2000) : undefined,
        priority: rawPriority,
      });
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      title,
      description,
      deliverable,
      ...(acceptanceChecks !== null ? { acceptanceChecks } : {}),
      tags,
      visibility,
      bountyAmountCents,
      requirements,
    },
  };
}

export interface UpdateProjectInput {
  title?: string;
  description?: string;
  deliverable?: string;
  acceptanceChecks?: string | null;
  tags?: string[];
  visibility?: ProjectVisibility;
  requirements?: RequirementDraftInput[];
}

export interface CreateInviteInput {
  email?: string;
  username?: string;
  expiresInDays?: number;
}

/**
 * Validates partial or full edits to an existing project and its structured requirements.
 * Both PUBLIC and PRIVATE visibility values are permitted for any account holder.
 */
export function validateUpdateProjectInput(raw: unknown): ValidationResult<UpdateProjectInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Request payload must be a JSON object."] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];
  const data: UpdateProjectInput = {};

  if (input.title !== undefined) {
    const title = typeof input.title === "string" ? input.title.trim() : "";
    if (title.length < 4) {
      errors.push("Project title must be at least 4 characters.");
    } else if (title.length > MAX_TITLE_LEN) {
      errors.push(`Project title must be at most ${MAX_TITLE_LEN} characters.`);
    } else {
      data.title = title;
    }
  }

  if (input.description !== undefined) {
    const description = typeof input.description === "string" ? input.description.trim() : "";
    if (description.length < 10) {
      errors.push("Project description must be at least 10 characters.");
    } else if (description.length > MAX_DESC_LEN) {
      errors.push(`Project description must be at most ${MAX_DESC_LEN} characters.`);
    } else {
      data.description = description;
    }
  }

  if (input.deliverable !== undefined) {
    const deliverable = typeof input.deliverable === "string" ? input.deliverable.trim() : "";
    if (deliverable.length < 4) {
      errors.push("Desired deliverable must be at least 4 characters.");
    } else if (deliverable.length > MAX_DELIVERABLE_LEN) {
      errors.push(`Desired deliverable must be at most ${MAX_DELIVERABLE_LEN} characters.`);
    } else {
      data.deliverable = deliverable;
    }
  }

  if (input.acceptanceChecks !== undefined) {
    if (input.acceptanceChecks === null || input.acceptanceChecks === "") {
      data.acceptanceChecks = null;
    } else if (typeof input.acceptanceChecks !== "string") {
      errors.push("Acceptance checks must be text.");
    } else {
      const cleaned = input.acceptanceChecks.replace(/\0/g, "").trim();
      if (/[\u0000-\u0008\u000b-\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(input.acceptanceChecks) ||
          cleaned.split(/\r?\n/).length > 50) {
        errors.push("Use up to 50 lines of acceptance checks without control characters.");
      } else if (cleaned.length > MAX_ACCEPTANCE_CHECKS_LEN) {
        errors.push(`Acceptance checks must be at most ${MAX_ACCEPTANCE_CHECKS_LEN} characters.`);
      } else {
        data.acceptanceChecks = cleaned || null;
      }
    }
  }

  if (input.visibility !== undefined) {
    const rawVis = typeof input.visibility === "string" ? input.visibility.toUpperCase() : "";
    if (rawVis !== "PUBLIC" && rawVis !== "PRIVATE") {
      errors.push('Visibility must be "PUBLIC" or "PRIVATE".');
    } else {
      data.visibility = rawVis;
    }
  }

  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags)) {
      errors.push("Tags must be an array of strings.");
    } else {
      data.tags = Array.from(
        new Set(
          input.tags
            .filter((t): t is string => typeof t === "string")
            .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9-]/g, ""))
            .filter((t) => t.length > 0 && t.length <= 32),
        ),
      ).slice(0, 8);
    }
  }

  if (input.requirements !== undefined) {
    if (!Array.isArray(input.requirements) || input.requirements.length === 0) {
      errors.push("Add at least one requirement item.");
    } else if (input.requirements.length > MAX_REQUIREMENTS) {
      errors.push(`At most ${MAX_REQUIREMENTS} requirement items are allowed.`);
    } else {
      const reqs: RequirementDraftInput[] = [];
      input.requirements.forEach((item, index) => {
        if (!item || typeof item !== "object") {
          errors.push(`Requirement #${index + 1} is invalid.`);
          return;
        }
        const rec = item as Record<string, unknown>;
        const reqTitle = typeof rec.title === "string" ? rec.title.trim() : "";
        const reqDetails = typeof rec.details === "string" ? rec.details.trim() : undefined;
        const rawPriority = typeof rec.priority === "string" ? rec.priority.toUpperCase() : "MUST_HAVE";
        if (reqTitle.length < 3) {
          errors.push(`Requirement #${index + 1} title must be at least 3 characters.`);
          return;
        }
        if (rawPriority !== "MUST_HAVE" && rawPriority !== "NICE_TO_HAVE") {
          errors.push(`Requirement #${index + 1} priority must be MUST_HAVE or NICE_TO_HAVE.`);
          return;
        }
        reqs.push({
          title: reqTitle.slice(0, 300),
          details: reqDetails ? reqDetails.slice(0, 2000) : undefined,
          priority: rawPriority,
        });
      });
      data.requirements = reqs;
    }
  }

  if (Object.keys(data).length === 0 && errors.length === 0) {
    errors.push("Provide at least one field to update.");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, data };
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const INVITE_USERNAME_RE = /^[a-z0-9](?:[a-z0-9_-]{1,28}[a-z0-9])?$/;

export function validateCreateInviteInput(raw: unknown): ValidationResult<CreateInviteInput> {
  if (raw === undefined || raw === null) {
    return { ok: true, data: {} };
  }
  if (typeof raw !== "object") {
    return { ok: false, errors: ["Invite payload must be a JSON object."] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];
  const data: CreateInviteInput = {};

  if (typeof input.recipient === "string" && input.recipient.trim() !== "") {
    const trimmed = input.recipient.trim().toLowerCase();
    if (trimmed.includes("@") && !trimmed.startsWith("@")) {
      if (!SIMPLE_EMAIL_RE.test(trimmed) || trimmed.length > 254) {
        errors.push("Enter a valid email address or @username.");
      } else {
        data.email = trimmed;
      }
    } else {
      const handle = trimmed.replace(/^@/, "");
      if (!INVITE_USERNAME_RE.test(handle)) {
        errors.push("Enter a valid email address or @username.");
      } else {
        data.username = handle;
      }
    }
  } else if (input.username !== undefined && input.username !== null && input.username !== "") {
    const handle = typeof input.username === "string" ? input.username.trim().toLowerCase().replace(/^@/, "") : "";
    if (!INVITE_USERNAME_RE.test(handle)) {
      errors.push("Invite username must be a valid @handle.");
    } else {
      data.username = handle;
    }
  } else if (input.email !== undefined && input.email !== null && input.email !== "") {
    const email = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
    if (!SIMPLE_EMAIL_RE.test(email) || email.length > 254) {
      errors.push("Invite email must be a valid email address.");
    } else {
      data.email = email;
    }
  }

  if (input.expiresInDays !== undefined && input.expiresInDays !== null && input.expiresInDays !== "") {
    if (
      typeof input.expiresInDays !== "number" ||
      !Number.isInteger(input.expiresInDays) ||
      input.expiresInDays < 1 ||
      input.expiresInDays > 365
    ) {
      errors.push("expiresInDays must be an integer between 1 and 365.");
    } else {
      data.expiresInDays = input.expiresInDays;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, data };
}

export type RequirementCoverageStatus = "MET" | "PARTIAL" | "PROPOSED";
export type SolutionEvaluationAction = "SHORTLIST" | "REQUEST_CHANGES" | "REJECT" | "ACCEPT";

export interface SolutionRequirementResponseInput {
  requirementItemId: string;
  status: RequirementCoverageStatus;
  notes?: string;
}

export interface CreateSolutionInput {
  summary: string;
  approach?: string;
  deliverableUrl?: string;
  repositoryUrl?: string;
  deliverableNotes?: string;
  responses: SolutionRequirementResponseInput[];
}

export interface UpdateSolutionInput {
  summary?: string;
  approach?: string;
  deliverableUrl?: string | null;
  repositoryUrl?: string | null;
  deliverableNotes?: string | null;
  responses?: SolutionRequirementResponseInput[];
  withdraw?: boolean;
}

export interface EvaluateSolutionInput {
  action: SolutionEvaluationAction;
  comment?: string;
}

export interface SolutionCommentInput {
  body: string;
}

const VALID_COVERAGE_STATUSES = new Set<RequirementCoverageStatus>(["MET", "PARTIAL", "PROPOSED"]);
const VALID_EVAL_ACTIONS = new Set<SolutionEvaluationAction>([
  "SHORTLIST",
  "REQUEST_CHANGES",
  "REJECT",
  "ACCEPT",
]);

function validateOptionalHttpUrl(
  raw: unknown,
  fieldLabel: string,
  errors: string[],
): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    errors.push(`${fieldLabel} must be a valid http:// or https:// URL.`);
    return undefined;
  }
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 2000) {
    errors.push(`${fieldLabel} is too long.`);
    return undefined;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      errors.push(`${fieldLabel} must use http:// or https://.`);
      return undefined;
    }
    return trimmed;
  } catch {
    errors.push(`${fieldLabel} must be a valid http:// or https:// URL.`);
    return undefined;
  }
}

function validateRequirementResponses(
  rawResponses: unknown,
  allowedRequirementIds: ReadonlySet<string>,
  errors: string[],
): SolutionRequirementResponseInput[] {
  if (rawResponses === undefined || rawResponses === null) return [];
  if (!Array.isArray(rawResponses)) {
    errors.push("Requirement responses must be an array.");
    return [];
  }

  const seen = new Set<string>();
  const responses: SolutionRequirementResponseInput[] = [];

  rawResponses.forEach((item, index) => {
    if (!item || typeof item !== "object") {
      errors.push(`Requirement response #${index + 1} is invalid.`);
      return;
    }
    const rec = item as Record<string, unknown>;
    const requirementItemId = typeof rec.requirementItemId === "string" ? rec.requirementItemId.trim() : "";
    if (!requirementItemId || !allowedRequirementIds.has(requirementItemId)) {
      errors.push(`Requirement response #${index + 1} references an unknown requirement item.`);
      return;
    }
    if (seen.has(requirementItemId)) {
      errors.push(`Duplicate response for requirement "${requirementItemId}".`);
      return;
    }
    seen.add(requirementItemId);

    const rawStatus = (typeof rec.status === "string" ? rec.status.toUpperCase() : "MET") as RequirementCoverageStatus;
    if (!VALID_COVERAGE_STATUSES.has(rawStatus)) {
      errors.push(`Requirement response #${index + 1} status must be MET, PARTIAL, or PROPOSED.`);
      return;
    }

    const notes = typeof rec.notes === "string" && rec.notes.trim() ? rec.notes.trim().slice(0, 1000) : undefined;
    responses.push({
      requirementItemId,
      status: rawStatus,
      ...(notes ? { notes } : {}),
    });
  });

  return responses;
}

export function validateCreateSolutionInput(
  raw: unknown,
  allowedRequirementIds: readonly string[],
): ValidationResult<CreateSolutionInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Solution payload must be a JSON object."] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];

  const summary = typeof input.summary === "string" ? input.summary.trim() : "";
  if (summary.length < 10) {
    errors.push("Solution summary must be at least 10 characters.");
  } else if (summary.length > 5000) {
    errors.push("Solution summary must be at most 5000 characters.");
  }

  const approach =
    typeof input.approach === "string" && input.approach.trim()
      ? input.approach.trim().slice(0, 10_000)
      : undefined;
  const deliverableNotes =
    typeof input.deliverableNotes === "string" && input.deliverableNotes.trim()
      ? input.deliverableNotes.trim().slice(0, 5000)
      : undefined;

  const deliverableUrl = validateOptionalHttpUrl(input.deliverableUrl, "Deliverable URL", errors);
  const repositoryUrl = validateOptionalHttpUrl(input.repositoryUrl, "Repository URL", errors);
  const responses = validateRequirementResponses(
    input.responses,
    new Set(allowedRequirementIds),
    errors,
  );

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      summary,
      ...(approach ? { approach } : {}),
      ...(deliverableUrl ? { deliverableUrl } : {}),
      ...(repositoryUrl ? { repositoryUrl } : {}),
      ...(deliverableNotes ? { deliverableNotes } : {}),
      responses,
    },
  };
}

export function validateUpdateSolutionInput(
  raw: unknown,
  allowedRequirementIds: readonly string[],
): ValidationResult<UpdateSolutionInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Update payload must be a JSON object."] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];
  const data: UpdateSolutionInput = {};

  if (input.withdraw === true) {
    return { ok: true, data: { withdraw: true } };
  }

  if (input.summary !== undefined) {
    const summary = typeof input.summary === "string" ? input.summary.trim() : "";
    if (summary.length < 10) {
      errors.push("Solution summary must be at least 10 characters.");
    } else if (summary.length > 5000) {
      errors.push("Solution summary must be at most 5000 characters.");
    } else {
      data.summary = summary;
    }
  }

  if (input.approach !== undefined) {
    data.approach = typeof input.approach === "string" ? input.approach.trim().slice(0, 10_000) : "";
  }

  if (input.deliverableNotes !== undefined) {
    data.deliverableNotes =
      typeof input.deliverableNotes === "string" && input.deliverableNotes.trim()
        ? input.deliverableNotes.trim().slice(0, 5000)
        : null;
  }

  if (input.deliverableUrl !== undefined) {
    data.deliverableUrl =
      input.deliverableUrl === null || input.deliverableUrl === ""
        ? null
        : (validateOptionalHttpUrl(input.deliverableUrl, "Deliverable URL", errors) ?? null);
  }

  if (input.repositoryUrl !== undefined) {
    data.repositoryUrl =
      input.repositoryUrl === null || input.repositoryUrl === ""
        ? null
        : (validateOptionalHttpUrl(input.repositoryUrl, "Repository URL", errors) ?? null);
  }

  if (input.responses !== undefined) {
    data.responses = validateRequirementResponses(
      input.responses,
      new Set(allowedRequirementIds),
      errors,
    );
  }

  if (Object.keys(data).length === 0 && errors.length === 0) {
    errors.push("Provide at least one field to update.");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, data };
}

export function validateEvaluateSolutionInput(raw: unknown): ValidationResult<EvaluateSolutionInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Evaluation payload must be a JSON object."] };
  }

  const input = raw as Record<string, unknown>;
  const errors: string[] = [];
  const action = (typeof input.action === "string" ? input.action.trim().toUpperCase() : "") as SolutionEvaluationAction;

  if (!VALID_EVAL_ACTIONS.has(action)) {
    errors.push('Action must be "SHORTLIST", "REQUEST_CHANGES", "REJECT", or "ACCEPT".');
  }

  let comment: string | undefined;
  if (input.comment !== undefined && input.comment !== null && input.comment !== "") {
    if (typeof input.comment !== "string") {
      errors.push("Evaluation comment must be a string.");
    } else {
      const trimmed = input.comment.trim();
      if (trimmed.length > 4000) {
        errors.push("Evaluation comment must be at most 4000 characters.");
      } else if (trimmed.length > 0) {
        comment = trimmed;
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      action,
      ...(comment ? { comment } : {}),
    },
  };
}

export function validateSolutionCommentInput(raw: unknown): ValidationResult<SolutionCommentInput> {
  if (!raw || typeof raw !== "object") {
    return { ok: false, errors: ["Comment payload must be a JSON object."] };
  }
  const input = raw as Record<string, unknown>;
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (body.length < 2) {
    return { ok: false, errors: ["Comment must be at least 2 characters."] };
  }
  if (body.length > 4000) {
    return { ok: false, errors: ["Comment must be at most 4000 characters."] };
  }
  return { ok: true, data: { body } };
}

/**
 * Parses a comma-separated tag input string into normalized, deduplicated tags
 * matching the server validator rules (lowercase alphanumeric + hyphens, max 8).
 */
export function parseTagsInput(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(",")
        .map((t) => t.trim().toLowerCase().replace(/[^a-z0-9-]/g, ""))
        .filter((t) => t.length > 0 && t.length <= 32),
    ),
  ).slice(0, 8);
}

export function slugifyProjectTitle(title: string, suffix?: string): string {
  const base = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);

  const safeBase = base || "project";
  if (!suffix) return safeBase;
  const cleanSuffix = suffix.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 12);
  return cleanSuffix ? `${safeBase}-${cleanSuffix}` : safeBase;
}

/**
 * Prevents open-redirect vulnerabilities during post-SSO draft restoration.
 * Only relative internal app paths starting with a single "/" are accepted.
 */
export function sanitizeReturnPath(candidate: string | string[] | null | undefined, fallback = "/projects/new"): string {
  if (typeof candidate !== "string") return fallback;
  const trimmed = candidate.trim();
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f\u007f\\]/.test(trimmed)) return fallback;
  // Browsers collapse dot segments. Never return a normalized protocol-relative path.
  try {
    const url = new URL(trimmed, "https://reqcore.invalid");
    if (url.origin !== "https://reqcore.invalid" || url.pathname.startsWith("//")) return fallback;
  } catch {
    return fallback;
  }
  return trimmed;
}
