/**
 * Pure domain service for updating a member's public handle (`username`),
 * display name (`name`), avatar/icon (`image`), and short profile bio (`bio`).
 */

import type { EntitlementUser } from "./entitlements.ts";
import { ConflictError } from "./errors.ts";

const USERNAME_RE = /^[a-z0-9](?:[a-z0-9_-]{1,28}[a-z0-9])?$/;
const RESERVED_USERNAMES = new Set([
  "admin",
  "administrator",
  "api",
  "about",
  "account",
  "auth",
  "explore",
  "help",
  "member",
  "mod",
  "moderator",
  "moderation",
  "privacy",
  "projects",
  "root",
  "signin",
  "signout",
  "staff",
  "support",
  "system",
  "terms",
]);

export const AVATAR_PRESET_IDS = [
  "compass",
  "rocket",
  "sparkles",
  "terminal",
  "layers",
  "cpu",
  "shield",
  "globe",
] as const;

export type AvatarPresetId = (typeof AVATAR_PRESET_IDS)[number];

const AVATAR_PRESET_SET = new Set<string>(AVATAR_PRESET_IDS);

export function parseAvatarPreset(image: string | null | undefined): AvatarPresetId | null {
  if (!image || !image.startsWith("preset:")) return null;
  const id = image.slice("preset:".length);
  return AVATAR_PRESET_SET.has(id) ? (id as AvatarPresetId) : null;
}

export const MAX_AVATAR_DATA_URL_LENGTH = 8192;
const PNG_DATA_URL_PREFIX = "data:image/png;base64,";
// Standard 8-byte PNG signature (\x89PNG\r\n\x1a\n) encoded in base64 starts with "iVBORw0KGgo".
const PNG_BASE64_MAGIC = "iVBORw0KGgo";
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function isSafeAvatarPngDataUrl(
  raw: string | null | undefined,
): raw is `data:image/png;base64,${string}` {
  if (!raw || !raw.startsWith(PNG_DATA_URL_PREFIX)) return false;
  if (raw.length > MAX_AVATAR_DATA_URL_LENGTH) return false;
  const payload = raw.slice(PNG_DATA_URL_PREFIX.length);
  if (!payload.startsWith(PNG_BASE64_MAGIC) || payload.length % 4 !== 0) return false;
  if (!STRICT_BASE64_RE.test(payload) || payload.length < 80) return false;
  // Cheap browser preview check. The profile endpoint also checks chunks, CRCs
  // and bounded decompression before storing a metadata-free image.
  try {
    const binary = atob(payload);
    if (btoa(binary) !== payload || binary.slice(8, 16) !== "\x00\x00\x00\x0dIHDR") return false;
    const head = new DataView(Uint8Array.from(binary.slice(16, 29), c => c.charCodeAt(0)).buffer);
    const side = head.getUint32(0);
    return side > 0 && side <= 128 && head.getUint32(4) === side &&
      head.getUint8(8) === 8 && [2, 6].includes(head.getUint8(9)) &&
      binary.slice(26, 29) === "\x00\x00\x00" &&
      binary.endsWith("\x00\x00\x00\x00IEND\xae\x42\x60\x82");
  } catch {
    return false;
  }
}

export function isValidAvatarImage(raw: string): boolean {
  if (parseAvatarPreset(raw)) return true;
  if (isSafeAvatarPngDataUrl(raw)) return true;
  if (raw.length > 500 || /[\u0000-\u001f\u007f]/.test(raw)) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Generates a clean, valid, non-reserved base username slug from a user's
 * display name or email local-part (max 22 chars so a collision suffix fits cleanly).
 */
export function generateDefaultUsernameBase(
  name?: string | null,
  email?: string | null,
): string {
  const candidates: string[] = [];
  if (name?.trim()) candidates.push(name.trim());
  if (email?.includes("@")) candidates.push(email.split("@")[0] ?? "");

  for (const raw of candidates) {
    const cleaned = raw
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "")
      .replace(/-{2,}/g, "-")
      .slice(0, 22)
      .replace(/[-_]+$/g, "");
    if (cleaned.length >= 2 && USERNAME_RE.test(cleaned) && !RESERVED_USERNAMES.has(cleaned)) {
      return cleaned;
    }
  }
  return "builder";
}

export interface UpdateProfileInput {
  username?: string | null;
  name?: string | null;
  bio?: string | null;
  image?: string | null;
}

export interface ProfileRecord {
  username: string | null;
  name: string | null;
  bio: string | null;
  image?: string | null;
}

export interface ProfileRepository {
  updateProfile(userId: string, data: UpdateProfileInput): Promise<ProfileRecord>;
}

export type UpdateProfileOutcome =
  | { ok: true; statusCode: 200; profile: ProfileRecord }
  | { ok: false; statusCode: 400 | 401 | 409; error: string };

export function validateProfileInput(
  raw: unknown,
): { ok: true; data: UpdateProfileInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "Profile payload must be a JSON object." };
  }
  const input = raw as Record<string, unknown>;
  const data: UpdateProfileInput = {};

  if (input.username !== undefined) {
    if (input.username === null || (typeof input.username === "string" && input.username.trim() === "")) {
      data.username = null;
    } else if (typeof input.username !== "string") {
      return { ok: false, error: "Username must be a string." };
    } else {
      const normalized = input.username.trim().toLowerCase().replace(/^@/, "");
      if (normalized.length < 2 || normalized.length > 30 || !USERNAME_RE.test(normalized)) {
        return {
          ok: false,
          error: "Username must be 2–30 characters using lowercase letters, numbers, hyphens, or underscores.",
        };
      }
      if (RESERVED_USERNAMES.has(normalized)) {
        return { ok: false, error: "That username is reserved. Please choose another." };
      }
      data.username = normalized;
    }
  }

  if (input.name !== undefined) {
    if (input.name === null || (typeof input.name === "string" && input.name.trim() === "")) {
      data.name = null;
    } else if (typeof input.name !== "string") {
      return { ok: false, error: "Display name must be a string." };
    } else {
      const trimmed = input.name.trim();
      if (trimmed.length > 80 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
        return { ok: false, error: "Display name must be at most 80 printable characters." };
      }
      data.name = trimmed;
    }
  }

  if (input.bio !== undefined) {
    if (input.bio === null || (typeof input.bio === "string" && input.bio.trim() === "")) {
      data.bio = null;
    } else if (typeof input.bio !== "string") {
      return { ok: false, error: "Bio must be a string." };
    } else {
      const trimmed = input.bio.trim();
      if (trimmed.length > 300 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(trimmed)) {
        return { ok: false, error: "Bio must be at most 300 characters." };
      }
      data.bio = trimmed;
    }
  }

  if (input.image !== undefined) {
    if (input.image === null || (typeof input.image === "string" && input.image.trim() === "")) {
      data.image = null;
    } else if (typeof input.image !== "string") {
      return { ok: false, error: "Avatar image must be a string." };
    } else {
      const trimmed = input.image.trim();
      if (!isValidAvatarImage(trimmed)) {
        return {
          ok: false,
          error: "Avatar must be a built-in icon preset, a compact 8-bit PNG avatar, or a valid https:// image URL (max 500 chars).",
        };
      }
      data.image = trimmed;
    }
  }

  if (Object.keys(data).length === 0) {
    return { ok: false, error: "Provide at least one profile field to update." };
  }

  return { ok: true, data };
}

export async function updateMemberProfile(params: {
  user: EntitlementUser | null | undefined;
  rawBody: unknown;
  repo: ProfileRepository;
}): Promise<UpdateProfileOutcome> {
  if (!params.user) {
    return { ok: false, statusCode: 401, error: "Sign in to update your profile." };
  }

  const parsed = validateProfileInput(params.rawBody);
  if (!parsed.ok) {
    return { ok: false, statusCode: 400, error: parsed.error };
  }

  try {
    const profile = await params.repo.updateProfile(params.user.id, parsed.data);
    return { ok: true, statusCode: 200, profile };
  } catch (err) {
    const isUniqueRace =
      err instanceof ConflictError ||
      Boolean(err && typeof err === "object" && "code" in err && (err as { code?: unknown }).code === "P2002");
    if (isUniqueRace) {
      return { ok: false, statusCode: 409, error: "That username is already taken. Choose another." };
    }
    throw err;
  }
}
