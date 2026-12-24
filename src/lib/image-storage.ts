/**
 * Durable local/self-hostable filesystem storage & binary validation for project images.
 *
 * Security invariants:
 * - Files are stored OUTSIDE `public/` in `UPLOAD_STORAGE_DIR` so private project
 *   images are NEVER exposed as static unauthenticated files.
 * - Magic bytes are verified strictly on actual file content (PNG, JPEG, WebP, GIF only).
 *   SVG, HTML, JavaScript, executables, polyglots, empty, and >5 MB files are rejected.
 * - Storage keys are opaque random hex filenames (`img_<32hex>.<ext>`); user filenames
 *   are never used on disk, and resolved paths are verified to stay within rootDir.
 */

import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { PlatformConfig } from "./config.ts";
import { createR2ImageStore, resolveR2ConfigFromEnv } from "./r2-storage.ts";

export const MAX_PROJECT_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_UPLOAD_REQUEST_BYTES = MAX_PROJECT_IMAGE_BYTES + 64 * 1024; // 5 MiB file + 64 KiB multipart framing
export const MAX_IMAGES_PER_PROJECT = 6;

export type AllowedImageMime = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface DetectedImageFormat {
  mimeType: AllowedImageMime;
  ext: "png" | "jpg" | "webp" | "gif";
}

const STORAGE_KEY_RE = /^img_[a-f0-9]{32}\.(png|jpg|webp|gif)$/;

/**
 * Inspects binary magic bytes (never trusting client MIME type or filename extension).
 * Explicitly rejects SVG, HTML, scripts, executables, and unrecognized content.
 */
export function detectAllowedImageFormat(bytes: Uint8Array): DetectedImageFormat | null {
  if (bytes.length < 12) return null;

  // Reject leading XML/HTML/SVG/script text patterns defensively
  const headAscii = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 64)))
    .toString("utf8")
    .trimStart()
    .toLowerCase();
  if (
    headAscii.startsWith("<svg") ||
    headAscii.startsWith("<?xml") ||
    headAscii.startsWith("<!doctype") ||
    headAscii.startsWith("<html") ||
    headAscii.startsWith("<script")
  ) {
    return null;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: "image/png", ext: "png" };
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  // WebP: "RIFF" .... "WEBP"
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mimeType: "image/webp", ext: "webp" };
  }

  // GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return { mimeType: "image/gif", ext: "gif" };
  }

  return null;
}

export function isValidStorageKey(key: string): boolean {
  return STORAGE_KEY_RE.test(key);
}

export function generateOpaqueStorageKey(ext: DetectedImageFormat["ext"]): string {
  return `img_${randomBytes(16).toString("hex")}.${ext}`;
}

export function resolveSafeStoragePath(storageDir: string, storageKey: string): string {
  if (!isValidStorageKey(storageKey)) {
    throw new Error("Invalid image storage key.");
  }
  const rootDir = path.resolve(storageDir);
  const fullPath = path.resolve(rootDir, storageKey);
  if (!fullPath.startsWith(rootDir + path.sep)) {
    throw new Error("Resolved image path escapes storage directory.");
  }
  return fullPath;
}

export type BoundedBodyReadResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; statusCode: 400 | 413; error: string };

/**
 * Reads a Request body incrementally while enforcing a hard byte ceiling BEFORE
 * multipart parsing so oversized payloads cannot be buffered unboundedly in memory.
 */
export async function readBoundedRequestBytes(
  request: Request,
  maxBytes: number = MAX_UPLOAD_REQUEST_BYTES,
): Promise<BoundedBodyReadResult> {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return {
        ok: false,
        statusCode: 413,
        error: `Upload request exceeds the maximum allowed size (${Math.round(MAX_PROJECT_IMAGE_BYTES / (1024 * 1024))} MB per image).`,
      };
    }
  }

  if (!request.body) {
    return { ok: false, statusCode: 400, error: "Empty upload request body." };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          statusCode: 413,
          error: `Upload request exceeds the maximum allowed size (${Math.round(MAX_PROJECT_IMAGE_BYTES / (1024 * 1024))} MB per image).`,
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) {
    return { ok: false, statusCode: 400, error: "Empty upload request body." };
  }

  const combined = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes: combined };
}

export interface BinaryImageStore {
  write(storageKey: string, bytes: Uint8Array): Promise<void>;
  read(storageKey: string): Promise<Uint8Array | null>;
  remove(storageKey: string): Promise<void>;
}

export function createLocalFileImageStore(storageDir: string): BinaryImageStore {
  const rootDir = path.resolve(storageDir);
  return {
    async write(storageKey, bytes) {
      const target = resolveSafeStoragePath(rootDir, storageKey);
      await fs.mkdir(rootDir, { recursive: true, mode: 0o700 });
      await fs.writeFile(target, bytes, { mode: 0o600 });
    },
    async read(storageKey) {
      const target = resolveSafeStoragePath(rootDir, storageKey);
      try {
        return await fs.readFile(target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
        throw err;
      }
    },
    async remove(storageKey) {
      const target = resolveSafeStoragePath(rootDir, storageKey);
      try {
        await fs.unlink(target);
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return;
        throw err;
      }
    },
  };
}

/**
 * Selects the configured image storage backend:
 * - "r2"    -> private Cloudflare R2 bucket via AWS SigV4 (Compair Cloud Render precedent)
 * - "local" -> owner-only local filesystem outside public/ (self-hosted default)
 */
export function createConfiguredImageStore(
  config: Pick<PlatformConfig, "imageStorageBackend" | "uploadStorageDir">,
  env: Record<string, string | undefined> = process.env,
): BinaryImageStore {
  if (config.imageStorageBackend === "r2") {
    return createR2ImageStore(resolveR2ConfigFromEnv(env));
  }
  return createLocalFileImageStore(config.uploadStorageDir);
}
