/**
 * Pure domain service for persisted Existing Solution Alternatives on
 * `/projects/[slug]`.
 *
 * Enforces:
 * - Strict project authorization via `resolveProjectDetailAccess` (404 on
 *   unauthorized PRIVATE/DRAFT projects).
 * - Maximum 12 persisted alternatives per project.
 * - Validated `https://` URLs and bounded text fields.
 * - Provenance integrity: only the project requester may mark an assessment
 *   cell `REQUESTER_CONFIRMED`.
 */

import type { PlatformConfig } from "./config.ts";
import {
  isAdmittedAccount,
  type EntitlementUser,
} from "./entitlements.ts";
import {
  sanitizeExternalHttpsUrl,
  type AlternativeAssessment,
  type AlternativeCellStatus,
  type AlternativeEvidenceSource,
} from "./existing-solutions.ts";
import {
  resolveProjectDetailAccess,
  type ProjectDetailSubject,
} from "./projects-service.ts";

export const MAX_ALTERNATIVES_PER_PROJECT = 12;

export interface PersistedProjectAlternative {
  id: string;
  projectId: string;
  authorId: string;
  authorLabel: string;
  name: string;
  url: string | null;
  pricing: string | null;
  summary: string | null;
  assessments: AlternativeAssessment[];
  createdAt: string;
  updatedAt: string;
}

export interface ProjectAlternativeRepoRow {
  id: string;
  projectId: string;
  authorId: string;
  name: string;
  nameNormalized: string;
  url: string | null;
  pricing: string | null;
  summary: string | null;
  assessmentsJson: string;
  createdAt: Date;
  updatedAt: Date;
  author: {
    username: string | null;
    name: string | null;
  };
}

export interface ProjectAlternativeRepo {
  listByProjectId(projectId: string): Promise<ProjectAlternativeRepoRow[]>;
  findById(id: string): Promise<ProjectAlternativeRepoRow | null>;
  countByProjectId(projectId: string): Promise<number>;
  findByProjectAndName(projectId: string, nameNormalized: string): Promise<{ id: string } | null>;
  create(data: {
    projectId: string;
    authorId: string;
    name: string;
    nameNormalized: string;
    url: string | null;
    pricing: string | null;
    summary: string | null;
    assessmentsJson: string;
  }): Promise<ProjectAlternativeRepoRow>;
  update(
    id: string,
    data: {
      name?: string;
      nameNormalized?: string;
      url?: string | null;
      pricing?: string | null;
      summary?: string | null;
      assessmentsJson?: string;
    },
  ): Promise<ProjectAlternativeRepoRow>;
  delete(id: string): Promise<void>;
}

const VALID_STATUSES = new Set<AlternativeCellStatus>([
  "MET",
  "PARTIAL",
  "UNMET",
  "UNKNOWN",
]);

const VALID_SOURCES = new Set<AlternativeEvidenceSource>([
  "DOCUMENTED",
  "COMMUNITY_TESTED",
  "REQUESTER_CONFIRMED",
]);

function cleanText(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.replace(/\0/g, "").replace(/\s+/g, " ").trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

export function normalizeAlternativeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

export function sanitizeAlternativeAssessments(
  raw: unknown,
  options: { allowRequesterConfirmed: boolean; validKeys?: ReadonlySet<string> },
): AlternativeAssessment[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: AlternativeAssessment[] = [];

  for (const item of raw.slice(0, 50)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.requirementKey === "string" ? rec.requirementKey.trim().toUpperCase() : "";
    if (!/^REQ-[1-9]\d{0,2}$/.test(key) || seen.has(key)) continue;
    if (options.validKeys && !options.validKeys.has(key)) continue;
    seen.add(key);

    const rawStatus = typeof rec.status === "string" ? rec.status.trim().toUpperCase() : "UNKNOWN";
    const status: AlternativeCellStatus = VALID_STATUSES.has(rawStatus as AlternativeCellStatus)
      ? (rawStatus as AlternativeCellStatus)
      : "UNKNOWN";

    const rawSource = typeof rec.source === "string" ? rec.source.trim().toUpperCase() : "DOCUMENTED";
    let source: AlternativeEvidenceSource = VALID_SOURCES.has(rawSource as AlternativeEvidenceSource)
      ? (rawSource as AlternativeEvidenceSource)
      : "DOCUMENTED";
    if (source === "REQUESTER_CONFIRMED" && !options.allowRequesterConfirmed) {
      source = "COMMUNITY_TESTED";
    }

    out.push({
      requirementKey: key,
      status,
      source,
      evidence: cleanText(rec.evidence, 400),
      sourceUrl: sanitizeExternalHttpsUrl(rec.sourceUrl),
      uncertainty: cleanText(rec.uncertainty, 300),
    });
  }

  return out;
}

export function parseStoredAssessmentsJson(rawJson: string): AlternativeAssessment[] {
  try {
    const parsed = JSON.parse(rawJson);
    return sanitizeAlternativeAssessments(parsed, { allowRequesterConfirmed: true });
  } catch {
    return [];
  }
}

export function serializeProjectAlternative(row: ProjectAlternativeRepoRow): PersistedProjectAlternative {
  return {
    id: row.id,
    projectId: row.projectId,
    authorId: row.authorId,
    authorLabel: row.author.username ? `@${row.author.username}` : (row.author.name ?? "member"),
    name: row.name,
    url: row.url,
    pricing: row.pricing,
    summary: row.summary,
    assessments: parseStoredAssessmentsJson(row.assessmentsJson),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listProjectAlternatives(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectDetailSubject | null;
  config: PlatformConfig;
  inviteToken?: string | null;
  repo: ProjectAlternativeRepo;
}): Promise<
  | { ok: true; statusCode: 200; alternatives: PersistedProjectAlternative[] }
  | { ok: false; statusCode: 404; error: string }
> {
  const access = resolveProjectDetailAccess({
    user: params.user,
    project: params.project,
    config: params.config,
    inviteToken: params.inviteToken,
  });
  if (!access.ok || !params.project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  const rows = await params.repo.listByProjectId(params.project.id);
  return {
    ok: true,
    statusCode: 200,
    alternatives: rows.map(serializeProjectAlternative),
  };
}

export async function createProjectAlternative(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectDetailSubject | null;
  requirementIds?: string[];
  requirementCount: number;
  config: PlatformConfig;
  inviteToken?: string | null;
  rawBody: unknown;
  repo: ProjectAlternativeRepo;
}): Promise<
  | { ok: true; statusCode: 201; alternative: PersistedProjectAlternative }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string }
> {
  const { user, project, requirementCount, config, inviteToken, rawBody, repo } = params;
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to add an existing solution candidate." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to edit alternatives." };
  }
  const access = resolveProjectDetailAccess({ user, project, config, inviteToken });
  if (!access.ok || !project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, statusCode: 400, error: "Request body must be a JSON object." };
  }

  const rec = rawBody as Record<string, unknown>;
  if (params.requirementIds && rec.assessments !== undefined &&
      JSON.stringify(rec.requirementIds) !== JSON.stringify(params.requirementIds)) {
    return { ok: false, statusCode: 409, error: "The requirements changed. Refresh before saving." };
  }
  const name = cleanText(rec.name, 80);
  if (!name || name.length < 2) {
    return { ok: false, statusCode: 400, error: "Candidate name must be between 2 and 80 characters." };
  }

  const rawUrl = typeof rec.url === "string" ? rec.url.trim() : "";
  const url = rawUrl ? sanitizeExternalHttpsUrl(rawUrl) : null;
  if (rawUrl && !url) {
    return { ok: false, statusCode: 400, error: "Candidate URL must be a valid https:// link." };
  }

  const count = await repo.countByProjectId(project.id);
  if (count >= MAX_ALTERNATIVES_PER_PROJECT) {
    return {
      ok: false,
      statusCode: 400,
      error: `A project can track at most ${MAX_ALTERNATIVES_PER_PROJECT} existing solution candidates.`,
    };
  }

  const nameNormalized = normalizeAlternativeName(name);
  const duplicate = await repo.findByProjectAndName(project.id, nameNormalized);
  if (duplicate) {
    return { ok: false, statusCode: 409, error: `"${name}" is already in this project's alternatives matrix.` };
  }

  const validKeys = new Set(
    Array.from({ length: Math.max(0, requirementCount) }, (_, idx) => `REQ-${idx + 1}`),
  );
  const isRequester = project.authorId === user.id;
  const assessments = sanitizeAlternativeAssessments(rec.assessments, {
    allowRequesterConfirmed: isRequester,
    validKeys,
  });

  const created = await repo.create({
    projectId: project.id,
    authorId: user.id,
    name,
    nameNormalized,
    url,
    pricing: cleanText(rec.pricing, 100),
    summary: cleanText(rec.summary, 300),
    assessmentsJson: JSON.stringify(assessments),
  });

  return {
    ok: true,
    statusCode: 201,
    alternative: serializeProjectAlternative(created),
  };
}

export async function updateProjectAlternative(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectDetailSubject | null;
  requirementIds?: string[];
  requirementCount: number;
  alternativeId: string;
  config: PlatformConfig;
  inviteToken?: string | null;
  rawBody: unknown;
  repo: ProjectAlternativeRepo;
}): Promise<
  | { ok: true; statusCode: 200; alternative: PersistedProjectAlternative }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string }
> {
  const { user, project, requirementCount, alternativeId, config, inviteToken, rawBody, repo } = params;
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to update an existing solution candidate." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to edit alternatives." };
  }
  const access = resolveProjectDetailAccess({ user, project, config, inviteToken });
  if (!access.ok || !project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  const existing = await repo.findById(alternativeId);
  if (!existing || existing.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Alternative candidate not found." };
  }

  const isRequester = project.authorId === user.id;
  const canEdit = isRequester || existing.authorId === user.id || user.role === "ADMIN";
  if (!canEdit) {
    return {
      ok: false,
      statusCode: 403,
      error: "Only the candidate contributor or the project requester can edit this candidate.",
    };
  }

  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) {
    return { ok: false, statusCode: 400, error: "Request body must be a JSON object." };
  }
  const rec = rawBody as Record<string, unknown>;
  if (params.requirementIds && rec.assessments !== undefined &&
      JSON.stringify(rec.requirementIds) !== JSON.stringify(params.requirementIds)) {
    return { ok: false, statusCode: 409, error: "The requirements changed. Refresh before saving." };
  }
  if (rec.expectedUpdatedAt !== undefined && rec.expectedUpdatedAt !== existing.updatedAt.toISOString()) {
    return { ok: false, statusCode: 409, error: "The candidate changed. Refresh before editing." };
  }
  // A contributor cannot transfer the requester’s verification to a different product.
  const confirmed = isRequester ? [] : parseStoredAssessmentsJson(existing.assessmentsJson)
    .filter(cell => cell.source === "REQUESTER_CONFIRMED");
  if (confirmed.length && ["name", "url", "pricing", "summary"].some(field => field in rec)) {
    return { ok: false, statusCode: 403, error: "Only the requester can change a confirmed candidate." };
  }
  const updateData: Parameters<ProjectAlternativeRepo["update"]>[1] = {};

  if (rec.name !== undefined) {
    const name = cleanText(rec.name, 80);
    if (!name || name.length < 2) {
      return { ok: false, statusCode: 400, error: "Candidate name must be between 2 and 80 characters." };
    }
    const nameNormalized = normalizeAlternativeName(name);
    if (nameNormalized !== existing.nameNormalized) {
      const duplicate = await repo.findByProjectAndName(project.id, nameNormalized);
      if (duplicate && duplicate.id !== existing.id) {
        return { ok: false, statusCode: 409, error: `"${name}" already exists on this project.` };
      }
    }
    updateData.name = name;
    updateData.nameNormalized = nameNormalized;
  }

  if (rec.url !== undefined) {
    const rawUrl = typeof rec.url === "string" ? rec.url.trim() : "";
    const url = rawUrl ? sanitizeExternalHttpsUrl(rawUrl) : null;
    if (rawUrl && !url) {
      return { ok: false, statusCode: 400, error: "Candidate URL must be a valid https:// link." };
    }
    updateData.url = url;
  }
  if (rec.pricing !== undefined) {
    updateData.pricing = cleanText(rec.pricing, 100);
  }
  if (rec.summary !== undefined) {
    updateData.summary = cleanText(rec.summary, 300);
  }
  if (rec.assessments !== undefined) {
    const validKeys = new Set(
      Array.from({ length: Math.max(0, requirementCount) }, (_, idx) => `REQ-${idx + 1}`),
    );
    const sanitized = sanitizeAlternativeAssessments(rec.assessments, {
      allowRequesterConfirmed: isRequester,
      validKeys,
    });
    // A contributor may still edit unrelated cells. Restore protected cells
    // from the locked row even if the client omitted or modified them.
    updateData.assessmentsJson = JSON.stringify([
      ...sanitized.filter(cell => !confirmed.some(c => c.requirementKey === cell.requirementKey)),
      ...confirmed,
    ]);
  }

  const updated = await repo.update(existing.id, updateData);
  return {
    ok: true,
    statusCode: 200,
    alternative: serializeProjectAlternative(updated),
  };
}

export async function deleteProjectAlternative(params: {
  user: EntitlementUser | null | undefined;
  project: ProjectDetailSubject | null;
  alternativeId: string;
  config: PlatformConfig;
  inviteToken?: string | null;
  repo: ProjectAlternativeRepo;
}): Promise<
  | { ok: true; statusCode: 200 }
  | { ok: false; statusCode: 401 | 403 | 404; error: string }
> {
  const { user, project, alternativeId, config, inviteToken, repo } = params;
  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to remove a candidate." };
  }
  if (!isAdmittedAccount(user, config)) {
    return { ok: false, statusCode: 403, error: "Your account is not authorized to remove candidates." };
  }
  const access = resolveProjectDetailAccess({ user, project, config, inviteToken });
  if (!access.ok || !project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }
  const existing = await repo.findById(alternativeId);
  if (!existing || existing.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Alternative candidate not found." };
  }
  const canDelete =
    project.authorId === user.id || existing.authorId === user.id || user.role === "ADMIN";
  if (!canDelete) {
    return {
      ok: false,
      statusCode: 403,
      error: "Only the candidate contributor or project requester can remove this candidate.",
    };
  }
  await repo.delete(existing.id);
  return { ok: true, statusCode: 200 };
}
