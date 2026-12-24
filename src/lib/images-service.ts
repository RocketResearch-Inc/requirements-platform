/**
 * Pure domain service for project image attachments.
 *
 * Enforces:
 * - Strict owner/admin authorization on upload & delete (404 on unauthorized PRIVATE projects).
 * - Strict `canAccessProject` authorization on viewing (404 on unauthorized PRIVATE projects,
 *   including instant revocation when invites are revoked or expired).
 * - Binary magic-byte validation (PNG, JPEG, WebP, GIF only; no SVG/HTML/executables),
 *   5 MiB size limit, max 6 images/project, and accessible alt text validation.
 */

import type { PlatformConfig } from "./config.ts";
import {
  canAccessProject,
  canManageOwnedResource,
  type EntitlementUser,
  type ProjectInviteGrant,
  type ProjectPolicySubject,
} from "./entitlements.ts";
import {
  MAX_IMAGES_PER_PROJECT,
  MAX_PROJECT_IMAGE_BYTES,
  detectAllowedImageFormat,
  generateOpaqueStorageKey,
  type AllowedImageMime,
  type BinaryImageStore,
} from "./image-storage.ts";

export interface ProjectImageRecord {
  id: string;
  projectId: string;
  uploadedById: string;
  storageKey: string;
  mimeType: string;
  byteSize: number;
  altText: string;
  order: number;
  hiddenAt?: Date | null;
  createdAt: Date;
}

export interface ImageProjectContext extends ProjectPolicySubject {
  slug: string;
  invites?: ProjectInviteGrant[];
}

export interface ProjectImageRepository {
  countByProject(projectId: string): Promise<number>;
  createImage(data: {
    projectId: string;
    uploadedById: string;
    storageKey: string;
    mimeType: AllowedImageMime;
    byteSize: number;
    altText: string;
    order: number;
  }): Promise<ProjectImageRecord>;
  findById(imageId: string): Promise<ProjectImageRecord | null>;
  deleteImage(imageId: string): Promise<void>;
}

export type UploadImageOutcome =
  | { ok: true; statusCode: 201; image: ProjectImageRecord }
  | { ok: false; statusCode: 400 | 401 | 403 | 404 | 409; error: string };

export type ReadImageOutcome =
  | {
      ok: true;
      statusCode: 200;
      image: ProjectImageRecord;
      bytes: Uint8Array;
      cacheControl: string;
    }
  | { ok: false; statusCode: 401 | 404; error: string };

export type DeleteImageOutcome =
  | { ok: true; statusCode: 200; deletedId: string }
  | { ok: false; statusCode: 401 | 403 | 404 | 409; error: string };

export function sanitizeImageAltText(raw: string | null | undefined): string {
  if (!raw) return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateImageAltText(raw: string | null | undefined): { ok: true; value: string } | { ok: false; error: string } {
  const cleaned = sanitizeImageAltText(raw);
  if (cleaned.length < 3) {
    return {
      ok: false,
      error: "Please provide accessible alt text (at least 3 characters) describing what the image shows.",
    };
  }
  if (cleaned.length > 200) {
    return {
      ok: false,
      error: "Image alt text must be 200 characters or fewer.",
    };
  }
  return { ok: true, value: cleaned };
}

export function buildProjectImageUrl(
  slug: string,
  imageId: string,
  inviteToken?: string | null,
): string {
  const base = `/api/projects/${encodeURIComponent(slug)}/images/${encodeURIComponent(imageId)}`;
  return inviteToken ? `${base}?invite=${encodeURIComponent(inviteToken)}` : base;
}

export interface DemoSampleIllustration {
  src: string;
  altText: string;
  provenanceLabel: string;
}

/** Site extensions may supply their own licensed demo art. */
export function getDemoSampleIllustration(
  _slug: string,
  _isSyntheticDemoMode: boolean,
): DemoSampleIllustration | null {
  return null;
}

export type UploadImageAuthOutcome =
  | { ok: true }
  | { ok: false; statusCode: 401 | 403 | 404 | 409; error: string };

/**
 * Preflight authorization check intended to run BEFORE reading any request body
 * or parsing multipart form data.
 */
export function checkUploadImageAuthorization(params: {
  user: EntitlementUser | null | undefined;
  project: ImageProjectContext | null | undefined;
  config: PlatformConfig;
  now?: Date;
}): UploadImageAuthOutcome {
  const { user, project, config, now } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to attach images to a project." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Project not found." };
  }

  if (!canManageOwnedResource(user, project.authorId, config)) {
    if (
      project.visibility === "PRIVATE" &&
      !canAccessProject(user, project, config, { invites: project.invites ?? [], now })
    ) {
      return { ok: false, statusCode: 404, error: "Project not found." };
    }
    return { ok: false, statusCode: 403, error: "Only the project owner can attach images." };
  }

  if (project.status === "ACCEPTED" || project.status === "CANCELLED") {
    return {
      ok: false,
      statusCode: 409,
      error: `Cannot attach images while project is ${project.status}.`,
    };
  }

  if (!config.imageUploadsEnabled) {
    return { ok: false, statusCode: 403, error: "Image uploads are disabled." };
  }
  return { ok: true };
}

export async function uploadProjectImage(params: {
  user: EntitlementUser | null | undefined;
  project: ImageProjectContext | null | undefined;
  bytes: Uint8Array;
  altText: string | null | undefined;
  config: PlatformConfig;
  repo: Pick<ProjectImageRepository, "countByProject" | "createImage">;
  store: Pick<BinaryImageStore, "write" | "remove">;
  now?: Date;
}): Promise<UploadImageOutcome> {
  const { user, project, bytes, altText, config, repo, store, now } = params;

  const authCheck = checkUploadImageAuthorization({ user, project, config, now });
  if (!authCheck.ok) {
    return authCheck;
  }
  // Narrowed by authCheck.ok === true
  const authedUser = user!;
  const authedProject = project!;

  const altValidation = validateImageAltText(altText);
  if (!altValidation.ok) {
    return { ok: false, statusCode: 400, error: altValidation.error };
  }

  if (bytes.length === 0) {
    return { ok: false, statusCode: 400, error: "Uploaded image file is empty." };
  }
  if (bytes.length > MAX_PROJECT_IMAGE_BYTES) {
    return {
      ok: false,
      statusCode: 400,
      error: `Image exceeds the maximum size limit of ${Math.round(MAX_PROJECT_IMAGE_BYTES / (1024 * 1024))} MB.`,
    };
  }

  const detected = detectAllowedImageFormat(bytes);
  if (!detected) {
    return {
      ok: false,
      statusCode: 400,
      error: "Unsupported or unsafe file content. Only PNG, JPEG, WebP, and GIF images are allowed (SVG and executable files are rejected).",
    };
  }

  const currentCount = await repo.countByProject(authedProject.id);
  if (currentCount >= MAX_IMAGES_PER_PROJECT) {
    return {
      ok: false,
      statusCode: 409,
      error: `Each project can have at most ${MAX_IMAGES_PER_PROJECT} attached images.`,
    };
  }

  const storageKey = generateOpaqueStorageKey(detected.ext);
  await store.write(storageKey, bytes);

  try {
    const image = await repo.createImage({
      projectId: authedProject.id,
      uploadedById: authedUser.id,
      storageKey,
      mimeType: detected.mimeType,
      byteSize: bytes.length,
      altText: altValidation.value,
      order: currentCount,
    });
    return { ok: true, statusCode: 201, image };
  } catch (err) {
    await store.remove(storageKey).catch(() => undefined);
    throw err;
  }
}

export async function readProjectImage(params: {
  user: EntitlementUser | null | undefined;
  project: ImageProjectContext | null | undefined;
  imageId: string;
  config: PlatformConfig;
  repo: Pick<ProjectImageRepository, "findById">;
  store: Pick<BinaryImageStore, "read">;
  inviteToken?: string | null;
  now?: Date;
}): Promise<ReadImageOutcome> {
  const { user, project, imageId, config, repo, store, inviteToken, now } = params;

  if (!project) {
    return { ok: false, statusCode: 404, error: "Image not found." };
  }

  if (!canAccessProject(user, project, config, { invites: project.invites ?? [], inviteToken, now })) {
    if (
      project.visibility === "PUBLIC" &&
      !user &&
      config.platformMode === "self-hosted" &&
      config.requireAuthToBrowse
    ) {
      return { ok: false, statusCode: 401, error: "Authentication required to view workspace images." };
    }
    return { ok: false, statusCode: 404, error: "Image not found." };
  }

  const image = await repo.findById(imageId);
  if (!image || image.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Image not found." };
  }
  // Quarantined images stay preserved in storage for admin moderation evidence,
  // but are hidden from non-admin viewers immediately.
  if (image.hiddenAt && user?.role !== "ADMIN") {
    return { ok: false, statusCode: 404, error: "Image not found." };
  }

  const bytes = await store.read(image.storageKey);
  if (!bytes) {
    return { ok: false, statusCode: 404, error: "Image file not found in storage." };
  }

  const anonymouslyPublic =
    !user &&
    !inviteToken &&
    !config.restrictedBeta &&
    !config.requireAuthToBrowse &&
    project.visibility === "PUBLIC" &&
    project.status !== "DRAFT";
  // Recheck access before reusing a public image because project visibility can change.
  const cacheControl = anonymouslyPublic
    ? "public, no-cache, must-revalidate"
    : "private, no-store, max-age=0";

  return {
    ok: true,
    statusCode: 200,
    image,
    bytes,
    cacheControl,
  };
}

export async function removeProjectImage(params: {
  user: EntitlementUser | null | undefined;
  project: ImageProjectContext | null | undefined;
  imageId: string;
  config: PlatformConfig;
  repo: Pick<ProjectImageRepository, "findById" | "deleteImage">;
  store: Pick<BinaryImageStore, "remove">;
  now?: Date;
}): Promise<DeleteImageOutcome> {
  const { user, project, imageId, config, repo, store, now } = params;

  if (!user) {
    return { ok: false, statusCode: 401, error: "Sign in to remove project images." };
  }
  if (!project) {
    return { ok: false, statusCode: 404, error: "Image not found." };
  }

  if (!canManageOwnedResource(user, project.authorId, config)) {
    if (project.visibility === "PRIVATE" && !canAccessProject(user, project, config, { invites: project.invites ?? [], now })) {
      return { ok: false, statusCode: 404, error: "Image not found." };
    }
    return { ok: false, statusCode: 403, error: "Only the project owner can remove images." };
  }

  if (project.status === "ACCEPTED" || project.status === "CANCELLED") {
    return {
      ok: false,
      statusCode: 409,
      error: `Cannot remove images while project is ${project.status}.`,
    };
  }

  const image = await repo.findById(imageId);
  if (!image || image.projectId !== project.id) {
    return { ok: false, statusCode: 404, error: "Image not found." };
  }
  // Quarantined images stay preserved in storage for admin moderation evidence,
  // but are hidden from non-admin viewers immediately.
  if (image.hiddenAt && user?.role !== "ADMIN") {
    return { ok: false, statusCode: 404, error: "Image not found." };
  }

  await repo.deleteImage(image.id);
  await store.remove(image.storageKey).catch(() => undefined);

  return { ok: true, statusCode: 200, deletedId: image.id };
}
