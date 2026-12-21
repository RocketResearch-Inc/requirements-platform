/**
 * HTTP route handler cores for project image upload, retrieval, and deletion.
 *
 * Kept framework-agnostic (standard Web `Request` / `Response`) with injectable
 * dependencies so the exact route execution path — auth-before-body-read,
 * streaming byte cap (`413`), multipart parsing, security/cache headers, and
 * disk I/O — is exercised directly by both Next.js route handlers and automated
 * runtime HTTP tests.
 */

import {
  SlidingWindowRateLimiter,
  buildRateLimitHeaders,
  extractClientIp,
  type RateLimiter,
} from "./abuse-controls.ts";
import type { PlatformConfig } from "./config.ts";
import type { EntitlementUser } from "./entitlements.ts";
import {
  MAX_UPLOAD_REQUEST_BYTES,
  readBoundedRequestBytes,
  type BinaryImageStore,
} from "./image-storage.ts";
import {
  buildProjectImageUrl,
  checkUploadImageAuthorization,
  readProjectImage,
  removeProjectImage,
  uploadProjectImage,
  type ImageProjectContext,
  type ProjectImageRepository,
} from "./images-service.ts";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export interface PostImageRouteDeps {
  config: PlatformConfig;
  getUser: () => Promise<EntitlementUser | null>;
  loadProject: (slug: string) => Promise<ImageProjectContext | null>;
  repo: Pick<ProjectImageRepository, "countByProject" | "createImage">;
  store: BinaryImageStore;
  maxRequestBytes?: number;
  rateLimiter?: RateLimiter;
  now?: Date;
}

const defaultUploadRateLimiter = new SlidingWindowRateLimiter({
  maxRequests: 20,
  windowMs: 10 * 60 * 1000,
  maxKeys: 5000,
});

export interface GetImageRouteDeps {
  config: PlatformConfig;
  getUser: () => Promise<EntitlementUser | null>;
  loadProject: (slug: string) => Promise<ImageProjectContext | null>;
  repo: Pick<ProjectImageRepository, "findById">;
  store: BinaryImageStore;
  now?: Date;
}

export interface DeleteImageRouteDeps {
  config: PlatformConfig;
  getUser: () => Promise<EntitlementUser | null>;
  loadProject: (slug: string) => Promise<ImageProjectContext | null>;
  repo: Pick<ProjectImageRepository, "findById" | "deleteImage">;
  store: BinaryImageStore;
  now?: Date;
}

export async function handlePostProjectImage(
  request: Request,
  slug: string,
  deps: PostImageRouteDeps,
): Promise<Response> {
  // 0. Fail closed immediately BEFORE reading body if durable image storage is disabled.
  if (!deps.config.imageUploadsEnabled) {
    return Response.json(
      {
        error:
          "Image uploads are disabled in this deployment because durable persistent storage is not configured.",
      },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await deps.getUser();
  const project = user ? await deps.loadProject(slug) : null;

  // 1. Authorize BEFORE reading or parsing any upload body.
  const authCheck = checkUploadImageAuthorization({
    user,
    project,
    config: deps.config,
    now: deps.now,
  });
  if (!authCheck.ok) {
    return Response.json(
      { error: authCheck.error },
      { status: authCheck.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  // 1b. Enforce per-account / client-IP upload rate limit BEFORE reading upload bytes.
  const limiter = deps.rateLimiter ?? defaultUploadRateLimiter;
  const clientIp = extractClientIp(request.headers, deps.config.trustedProxyMode);
  const rateDecision = limiter.check(`img-upload:${user!.id}:${clientIp}`, deps.now?.getTime());
  if (!rateDecision.allowed) {
    return Response.json(
      { error: "Too many image uploads. Please wait before uploading again." },
      {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          ...buildRateLimitHeaders(rateDecision),
        },
      },
    );
  }

  // 2. Enforce multipart content type and strict streaming body cap BEFORE multipart parsing.
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("multipart/form-data")) {
    return Response.json(
      { error: "Expected multipart/form-data containing an image file and altText." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const maxRequestBytes = deps.maxRequestBytes ?? MAX_UPLOAD_REQUEST_BYTES;
  const bounded = await readBoundedRequestBytes(request, maxRequestBytes);
  if (!bounded.ok) {
    return Response.json(
      { error: bounded.error },
      { status: bounded.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  // 3. Parse multipart strictly from the already-bounded buffer.
  let formData: FormData;
  try {
    const bufferedRequest = new Request(request.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: Buffer.from(bounded.bytes),
    });
    formData = await bufferedRequest.formData();
  } catch {
    return Response.json(
      { error: "Malformed multipart/form-data upload payload." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const fileEntry = formData.get("file");
  const altEntry = formData.get("altText");
  const altText = typeof altEntry === "string" ? altEntry : "";

  if (!(fileEntry instanceof File)) {
    return Response.json(
      { error: "Please select an image file to upload." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const outcome = await uploadProjectImage({
    user,
    project,
    bytes,
    altText,
    config: deps.config,
    repo: deps.repo,
    store: deps.store,
    now: deps.now,
  });

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return Response.json(
    {
      image: {
        id: outcome.image.id,
        altText: outcome.image.altText,
        mimeType: outcome.image.mimeType,
        byteSize: outcome.image.byteSize,
        order: outcome.image.order,
        url: buildProjectImageUrl(slug, outcome.image.id),
      },
    },
    { status: 201, headers: NO_STORE_HEADERS },
  );
}

export async function handleGetProjectImage(
  request: Request,
  slug: string,
  imageId: string,
  deps: GetImageRouteDeps,
): Promise<Response> {
  const inviteToken = new URL(request.url).searchParams.get("invite");
  const user = await deps.getUser().catch(() => null);
  const project = await deps.loadProject(slug);

  const outcome = await readProjectImage({
    user,
    project,
    imageId,
    config: deps.config,
    repo: deps.repo,
    store: deps.store,
    inviteToken,
    now: deps.now,
  });

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  const ext = outcome.image.storageKey.split(".").pop() ?? "bin";
  return new Response(Buffer.from(outcome.bytes), {
    status: 200,
    headers: {
      "Content-Type": outcome.image.mimeType,
      "Content-Length": String(outcome.bytes.byteLength),
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": `inline; filename="project-image.${ext}"`,
      "Cache-Control": outcome.cacheControl,
      Vary: "Cookie",
    },
  });
}

export async function handleDeleteProjectImage(
  _request: Request,
  slug: string,
  imageId: string,
  deps: DeleteImageRouteDeps,
): Promise<Response> {
  const user = await deps.getUser();
  const project = await deps.loadProject(slug);

  const outcome = await removeProjectImage({
    user,
    project,
    imageId,
    config: deps.config,
    repo: deps.repo,
    store: deps.store,
    now: deps.now,
  });

  if (!outcome.ok) {
    return Response.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return Response.json(
    { deletedId: outcome.deletedId },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}
