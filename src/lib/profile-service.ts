/**
 * Pure domain service for updating a member's public handle (`username`),
 * display name (`name`), and short profile bio (`bio`).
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

export interface UpdateProfileInput {
  username?: string | null;
  name?: string | null;
  bio?: string | null;
}

export interface ProfileRecord {
  username: string | null;
  name: string | null;
  bio: string | null;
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
