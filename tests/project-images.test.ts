import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/lib/config.ts";
import {
  MAX_IMAGES_PER_PROJECT,
  MAX_PROJECT_IMAGE_BYTES,
  createLocalFileImageStore,
  detectAllowedImageFormat,
  generateOpaqueStorageKey,
  readBoundedRequestBytes,
  resolveSafeStoragePath,
} from "../src/lib/image-storage.ts";
import {
  buildProjectImageUrl,
  checkUploadImageAuthorization,
  getDemoSampleIllustration,
  readProjectImage,
  removeProjectImage,
  uploadProjectImage,
  type ProjectImageRecord,
} from "../src/lib/images-service.ts";
import {
  handleDeleteProjectImage,
  handleGetProjectImage,
  handlePostProjectImage,
} from "../src/lib/image-route-handlers.ts";

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// Minimal valid binary headers for PNG, JPEG, WebP, GIF
const VALID_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const VALID_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const VALID_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
const VALID_GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00]);

const config = loadConfig({ PLATFORM_MODE: "hosted", IMAGE_UPLOADS_ENABLED: "true" });
const now = new Date("2026-12-20T04:00:00Z");

const owner = {
  id: "u-owner",
  email: "owner@example.com",
  emailVerified: now,
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
};

const invitee = {
  id: "u-invitee",
  email: "invitee@example.com",
  emailVerified: now,
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
};

const stranger = {
  id: "u-stranger",
  email: "stranger@example.com",
  emailVerified: now,
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
};

test("binary magic-byte validation accepts PNG/JPEG/WebP/GIF and rejects SVG, HTML, scripts, and spoofed bytes", () => {
  assert.deepEqual(detectAllowedImageFormat(VALID_PNG), { mimeType: "image/png", ext: "png" });
  assert.deepEqual(detectAllowedImageFormat(VALID_JPEG), { mimeType: "image/jpeg", ext: "jpg" });
  assert.deepEqual(detectAllowedImageFormat(VALID_WEBP), { mimeType: "image/webp", ext: "webp" });
  assert.deepEqual(detectAllowedImageFormat(VALID_GIF), { mimeType: "image/gif", ext: "gif" });

  assert.equal(detectAllowedImageFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')), null);
  assert.equal(detectAllowedImageFormat(Buffer.from("<?xml version=\"1.0\"?><svg></svg>")), null);
  assert.equal(detectAllowedImageFormat(Buffer.from("<!DOCTYPE html><html><body>hi</body></html>")), null);
  assert.equal(detectAllowedImageFormat(Buffer.from("#!/bin/sh\nrm -rf /")), null);
  assert.equal(detectAllowedImageFormat(new Uint8Array([1, 2, 3, 4])), null);
});

test("storage keys are opaque and reject path traversal or unsafe extensions", () => {
  const key = generateOpaqueStorageKey("png");
  assert.match(key, /^img_[a-f0-9]{32}\.png$/);

  const root = "/tmp/reqcore-test-store";
  assert.equal(resolveSafeStoragePath(root, key), path.resolve(root, key));

  for (const badKey of ["../etc/passwd", "subdir/img.png", "evil.svg", "my file.png", ""]) {
    assert.throws(() => resolveSafeStoragePath(root, badKey), /Invalid image storage key/);
  }
});

test("readBoundedRequestBytes rejects oversized Content-Length and oversized chunked streams with 413", async () => {
  const declaredTooLarge = new Request("http://127.0.0.1/api/projects/x/images", {
    method: "POST",
    headers: { "content-length": String(MAX_PROJECT_IMAGE_BYTES + 200_000) },
    body: "small",
  });
  const res1 = await readBoundedRequestBytes(declaredTooLarge, 1024);
  assert.equal(res1.ok, false);
  if (!res1.ok) assert.equal(res1.statusCode, 413);

  // Stream with no Content-Length exceeding maxBytes mid-stream
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(600));
      controller.enqueue(new Uint8Array(600));
      controller.close();
    },
  });
  const streamedTooLarge = new Request("http://127.0.0.1/api/projects/x/images", {
    method: "POST",
    body: stream,
    duplex: "half",
  } as RequestInit);
  const res2 = await readBoundedRequestBytes(streamedTooLarge, 1024);
  assert.equal(res2.ok, false);
  if (!res2.ok) assert.equal(res2.statusCode, 413);
});

test("end-to-end local filesystem persistence, authorization, private 404 isolation, revocation, and cleanup", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reqcore-img-test-"));
  const store = createLocalFileImageStore(tmpDir);
  const records: ProjectImageRecord[] = [];
  const repo = {
    async countByProject(projectId: string) {
      return records.filter((r) => r.projectId === projectId).length;
    },
    async createImage(data: Omit<ProjectImageRecord, "id" | "createdAt">) {
      const rec: ProjectImageRecord = {
        id: `imgrec_${records.length + 1}`,
        ...data,
        createdAt: now,
      };
      records.push(rec);
      return rec;
    },
    async findById(id: string) {
      return records.find((r) => r.id === id) ?? null;
    },
    async deleteImage(id: string) {
      const idx = records.findIndex((r) => r.id === id);
      if (idx >= 0) records.splice(idx, 1);
    },
  };

  try {
    const activeInvite = {
      invitedUserId: invitee.id,
      email: invitee.email,
      token: "tok_priv_img",
      revokedAt: null as Date | null,
      expiresAt: new Date("2026-12-30T00:00:00Z"),
    };
    const privateProj = {
      id: "p-priv",
      slug: "private-wireframes",
      authorId: owner.id,
      visibility: "PRIVATE" as const,
      status: "OPEN" as const,
      invites: [activeInvite],
    };

    // Preflight authorization rejects guest (401), stranger on PRIVATE (404), non-owner invitee (403) BEFORE body read
    assert.equal(checkUploadImageAuthorization({ user: null, project: privateProj, config, now }).ok, false);
    const strangerAuth = checkUploadImageAuthorization({ user: stranger, project: privateProj, config, now });
    assert.equal(strangerAuth.ok, false);
    if (!strangerAuth.ok) assert.equal(strangerAuth.statusCode, 404);
    const inviteeAuth = checkUploadImageAuthorization({ user: invitee, project: privateProj, config, now });
    assert.equal(inviteeAuth.ok, false);
    if (!inviteeAuth.ok) assert.equal(inviteeAuth.statusCode, 403);

    // Owner cannot upload SVG or missing alt text
    const svgUpload = await uploadProjectImage({
      user: owner,
      project: privateProj,
      bytes: Buffer.from("<svg><script>alert(1)</script></svg>"),
      altText: "Malicious SVG attempt",
      config,
      repo,
      store,
      now,
    });
    assert.equal(svgUpload.ok, false);
    assert.equal(svgUpload.statusCode, 400);

    const shortAlt = await uploadProjectImage({
      user: owner,
      project: privateProj,
      bytes: VALID_PNG,
      altText: "hi",
      config,
      repo,
      store,
      now,
    });
    assert.equal(shortAlt.ok, false);
    assert.equal(shortAlt.statusCode, 400);

    // Owner uploads valid PNG to PRIVATE project
    const uploaded = await uploadProjectImage({
      user: owner,
      project: privateProj,
      bytes: VALID_PNG,
      altText: "Private dashboard wireframe showing sidebar navigation",
      config,
      repo,
      store,
      now,
    });
    assert.equal(uploaded.ok, true);
    assert.equal(uploaded.statusCode, 201);
    assert.ok(fs.existsSync(path.join(tmpDir, uploaded.image.storageKey)));

    // Reading private image: owner & active invitee get 200 with private no-store cache control
    const ownerRead = await readProjectImage({
      user: owner,
      project: privateProj,
      imageId: uploaded.image.id,
      config,
      repo,
      store,
      now,
    });
    assert.equal(ownerRead.ok, true);
    assert.equal(ownerRead.cacheControl, "private, no-store, max-age=0");
    assert.deepEqual(Buffer.from(ownerRead.bytes), Buffer.from(VALID_PNG));

    const inviteeRead = await readProjectImage({
      user: invitee,
      project: privateProj,
      imageId: uploaded.image.id,
      config,
      repo,
      store,
      now,
    });
    assert.equal(inviteeRead.ok, true);

    // Guest & stranger get 404 (no existence leak)
    assert.equal(
      (await readProjectImage({ user: null, project: privateProj, imageId: uploaded.image.id, config, repo, store, now })).statusCode,
      404,
    );
    assert.equal(
      (await readProjectImage({ user: stranger, project: privateProj, imageId: uploaded.image.id, config, repo, store, now })).statusCode,
      404,
    );

    // Revoking invite immediately blocks invitee from reading private image (404)
    activeInvite.revokedAt = new Date("2026-12-20T03:00:00Z");
    assert.equal(
      (await readProjectImage({ user: invitee, project: privateProj, imageId: uploaded.image.id, config, repo, store, now })).statusCode,
      404,
    );

    // Non-owner cannot delete; owner deletes DB record + disk file
    assert.equal(
      (await removeProjectImage({ user: stranger, project: privateProj, imageId: uploaded.image.id, config, repo, store, now })).statusCode,
      404,
    );
    const removed = await removeProjectImage({
      user: owner,
      project: privateProj,
      imageId: uploaded.image.id,
      config,
      repo,
      store,
      now,
    });
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(path.join(tmpDir, uploaded.image.storageKey)), false);

    // Enforces max 6 images per project
    const publicProj = { ...privateProj, id: "p-pub", visibility: "PUBLIC" as const, invites: [] };
    for (let i = 0; i < MAX_IMAGES_PER_PROJECT; i += 1) {
      const r = await uploadProjectImage({
        user: owner,
        project: publicProj,
        bytes: VALID_JPEG,
        altText: `Mockup screen ${i + 1}`,
        config,
        repo,
        store,
        now,
      });
      assert.equal(r.ok, true);
    }
    const seventh = await uploadProjectImage({
      user: owner,
      project: publicProj,
      bytes: VALID_JPEG,
      altText: "Seventh image should fail",
      config,
      repo,
      store,
      now,
    });
    assert.equal(seventh.ok, false);
    assert.equal(seventh.statusCode, 409);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("uses generic branding, omits demo illustrations, and wires the image routes", () => {
  assert.equal(loadConfig({}).appName, "Requirements");
  assert.equal(buildProjectImageUrl("my-spec", "img_1", "tok"), "/api/projects/my-spec/images/img_1?invite=tok");

  assert.equal(getDemoSampleIllustration("synthetic-project", true), null);

  // Verify Next.js route files wire directly to the hardened handler cores
  const postRoute = read("src/app/api/projects/[slug]/images/route.ts");
  assert.match(postRoute, /handlePostProjectImage\(/);
  const itemRoute = read("src/app/api/projects/[slug]/images/[imageId]/route.ts");
  assert.match(itemRoute, /handleGetProjectImage\(/);
  assert.match(itemRoute, /handleDeleteProjectImage\(/);
});

test("project image responses only allow cache reuse after revalidation for anonymous public access", async () => {
  const project = {
    id: "p-cache",
    slug: "cache-spec",
    authorId: owner.id,
    visibility: "PUBLIC" as const,
    status: "OPEN" as const,
  };
  const image: ProjectImageRecord = {
    id: "img-cache",
    projectId: project.id,
    uploadedById: owner.id,
    storageKey: "example.png",
    mimeType: "image/png",
    byteSize: VALID_PNG.byteLength,
    altText: "Example image",
    order: 0,
    createdAt: now,
  };
  const request = new Request(`http://localhost/api/projects/${project.slug}/images/${image.id}`);
  const deps = {
    config,
    getUser: async () => null,
    loadProject: async () => project,
    repo: { findById: async () => image },
    store: {
      read: async () => VALID_PNG,
      write: async () => {},
      remove: async () => {},
    },
    now,
  };

  const publicResponse = await handleGetProjectImage(request, project.slug, image.id, deps);
  assert.equal(publicResponse.status, 200);
  assert.equal(publicResponse.headers.get("cache-control"), "public, no-cache, must-revalidate");
  assert.equal(publicResponse.headers.get("vary"), "Cookie");

  const privateProject = { ...project, visibility: "PRIVATE" as const };
  const draftProject = { ...project, status: "DRAFT" as const };
  const authenticated = { ...deps, getUser: async () => owner };
  const restrictedConfig = loadConfig({ REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: owner.email });
  const cases = [
    { label: "authenticated public access", deps: authenticated, status: 200 },
    { label: "guest in restricted beta", deps: { ...deps, config: restrictedConfig }, status: 404 },
    { label: "unlisted member in restricted beta", deps: { ...deps, config: restrictedConfig, getUser: async () => invitee }, status: 404 },
    {
      label: "restricted beta public access",
      deps: { ...authenticated, config: restrictedConfig },
      status: 200,
    },
    {
      label: "owner preview of public draft",
      deps: { ...authenticated, loadProject: async () => draftProject },
      status: 200,
    },
    {
      label: "anonymous after project becomes private",
      deps: { ...deps, loadProject: async () => privateProject },
      status: 404,
    },
  ];
  for (const entry of cases) {
    const response = await handleGetProjectImage(request, project.slug, image.id, entry.deps);
    assert.equal(response.status, entry.status, entry.label);
    assert.equal(response.headers.get("cache-control"), "private, no-store, max-age=0", entry.label);
    assert.equal(response.headers.get("vary"), "Cookie", entry.label);
  }
});

test("HTTP route handlers reject unauthorized uploads BEFORE consuming body stream and enforce streaming 413 cap", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "reqcore-http-img-"));
  const store = createLocalFileImageStore(tmpDir);
  const records: ProjectImageRecord[] = [];
  const repo = {
    async countByProject(projectId: string) {
      return records.filter((r) => r.projectId === projectId).length;
    },
    async createImage(data: Omit<ProjectImageRecord, "id" | "createdAt">) {
      const rec: ProjectImageRecord = {
        id: `httpimg_${records.length + 1}`,
        ...data,
        createdAt: now,
      };
      records.push(rec);
      return rec;
    },
    async findById(id: string) {
      return records.find((r) => r.id === id) ?? null;
    },
    async deleteImage(id: string) {
      const idx = records.findIndex((r) => r.id === id);
      if (idx >= 0) records.splice(idx, 1);
    },
  };

  try {
    const activeInvite = {
      invitedUserId: invitee.id,
      email: invitee.email,
      token: "tok_http_priv",
      revokedAt: null as Date | null,
      expiresAt: new Date("2026-12-30T00:00:00Z"),
    };
    const privateProj = {
      id: "p-http-priv",
      slug: "private-http-spec",
      authorId: owner.id,
      visibility: "PRIVATE" as const,
      status: "OPEN" as const,
      invites: [activeInvite],
    };
    const publicProj = {
      id: "p-http-pub",
      slug: "public-http-spec",
      authorId: owner.id,
      visibility: "PUBLIC" as const,
      status: "OPEN" as const,
      invites: [],
    };
    const loadProject = async (slug: string) =>
      slug === privateProj.slug ? privateProj : slug === publicProj.slug ? publicProj : null;

    // Helper that creates a streaming POST request (highWaterMark: 0 so pull only runs on actual read)
    const makeTrackedStreamRequest = (url: string) => {
      let pulled = false;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled = true;
            controller.enqueue(new Uint8Array(64));
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const req = new Request(url, {
        method: "POST",
        headers: { "content-type": "multipart/form-data; boundary=----test" },
        body: stream,
        duplex: "half",
      } as RequestInit);
      return { req, wasPulled: () => pulled };
    };

    // 1. Anonymous guest -> 401 BEFORE reading body
    const guestReq = makeTrackedStreamRequest("http://127.0.0.1/api/projects/public-http-spec/images");
    const guestRes = await handlePostProjectImage(guestReq.req, publicProj.slug, {
      config,
      getUser: async () => null,
      loadProject,
      repo,
      store,
      now,
    });
    assert.equal(guestRes.status, 401);
    assert.equal(guestReq.wasPulled(), false, "Guest upload must not consume body stream");
    assert.equal(guestReq.req.bodyUsed, false);

    // 2. Non-owner on PUBLIC project -> 403 BEFORE reading body
    const nonOwnerReq = makeTrackedStreamRequest("http://127.0.0.1/api/projects/public-http-spec/images");
    const nonOwnerRes = await handlePostProjectImage(nonOwnerReq.req, publicProj.slug, {
      config,
      getUser: async () => stranger,
      loadProject,
      repo,
      store,
      now,
    });
    assert.equal(nonOwnerRes.status, 403);
    assert.equal(nonOwnerReq.wasPulled(), false, "Non-owner upload must not consume body stream");
    assert.equal(nonOwnerReq.req.bodyUsed, false);

    // 3. Uninvited stranger on PRIVATE project -> 404 BEFORE reading body
    const strangerPrivReq = makeTrackedStreamRequest("http://127.0.0.1/api/projects/private-http-spec/images");
    const strangerPrivRes = await handlePostProjectImage(strangerPrivReq.req, privateProj.slug, {
      config,
      getUser: async () => stranger,
      loadProject,
      repo,
      store,
      now,
    });
    assert.equal(strangerPrivRes.status, 404);
    assert.equal(strangerPrivReq.wasPulled(), false, "Stranger PRIVATE upload must not consume body stream");
    assert.equal(strangerPrivReq.req.bodyUsed, false);

    // 4. Authorized owner sending oversized chunked multipart (NO Content-Length) -> 413 early abort
    let chunksPulled = 0;
    let streamCancelled = false;
    const hugeChunkedStream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          chunksPulled += 1;
          if (chunksPulled > 20) {
            controller.close();
            return;
          }
          controller.enqueue(new Uint8Array(512));
        },
        cancel() {
          streamCancelled = true;
        },
      },
      { highWaterMark: 0 },
    );
    const oversizedChunkedReq = new Request("http://127.0.0.1/api/projects/public-http-spec/images", {
      method: "POST",
      headers: { "content-type": "multipart/form-data; boundary=----huge" },
      body: hugeChunkedStream,
      duplex: "half",
    } as RequestInit);
    const oversizedRes = await handlePostProjectImage(oversizedChunkedReq, publicProj.slug, {
      config,
      getUser: async () => owner,
      loadProject,
      repo,
      store,
      maxRequestBytes: 1024,
      now,
    });
    assert.equal(oversizedRes.status, 413);
    assert.equal(streamCancelled, true, "Oversized chunked stream must be cancelled early");
    assert.ok(chunksPulled <= 4, `Expected early abort, pulled ${chunksPulled} chunks`);

    // 5. Authorized owner sending SVG disguised as image/png -> 400 and zero files written
    const svgForm = new FormData();
    svgForm.append("file", new File([Buffer.from("<svg><script>alert(1)</script></svg>")], "evil.png", { type: "image/png" }));
    svgForm.append("altText", "Disguised SVG image");
    const svgRes = await handlePostProjectImage(
      new Request("http://127.0.0.1/api/projects/public-http-spec/images", { method: "POST", body: svgForm }),
      publicProj.slug,
      { config, getUser: async () => owner, loadProject, repo, store, now },
    );
    assert.equal(svgRes.status, 400);
    assert.equal(fs.readdirSync(tmpDir).length, 0);

    // 6. Owner uploads valid PNG to PRIVATE project via real multipart FormData -> 201
    const privForm = new FormData();
    privForm.append("file", new File([Buffer.from(VALID_PNG)], "wireframe.png", { type: "image/png" }));
    privForm.append("altText", "Private architecture schematic");
    const privUploadRes = await handlePostProjectImage(
      new Request("http://127.0.0.1/api/projects/private-http-spec/images", { method: "POST", body: privForm }),
      privateProj.slug,
      { config, getUser: async () => owner, loadProject, repo, store, now },
    );
    assert.equal(privUploadRes.status, 201);
    const uploadedBody = (await privUploadRes.json()) as { image: { id: string; url: string } };
    const privImageId = uploadedBody.image.id;
    assert.equal(uploadedBody.image.url, `/api/projects/${privateProj.slug}/images/${privImageId}`);
    assert.equal(fs.readdirSync(tmpDir).length, 1);

    // 7. GET PRIVATE image: owner gets 200 with strict private/no-store + Vary: Cookie + nosniff + sandbox CSP
    const ownerGet = await handleGetProjectImage(
      new Request(`http://127.0.0.1/api/projects/${privateProj.slug}/images/${privImageId}`),
      privateProj.slug,
      privImageId,
      { config, getUser: async () => owner, loadProject, repo, store, now },
    );
    assert.equal(ownerGet.status, 200);
    assert.equal(ownerGet.headers.get("content-type"), "image/png");
    assert.equal(ownerGet.headers.get("cache-control"), "private, no-store, max-age=0");
    assert.equal(ownerGet.headers.get("vary"), "Cookie");
    assert.equal(ownerGet.headers.get("x-content-type-options"), "nosniff");
    assert.equal(ownerGet.headers.get("content-security-policy"), "default-src 'none'; sandbox");
    assert.deepEqual(Buffer.from(await ownerGet.arrayBuffer()), Buffer.from(VALID_PNG));

    // 8. GET PRIVATE image: anonymous guest & uninvited stranger get 404 with private/no-store + Vary: Cookie
    for (const viewer of [null, stranger]) {
      const deniedGet = await handleGetProjectImage(
        new Request(`http://127.0.0.1/api/projects/${privateProj.slug}/images/${privImageId}`),
        privateProj.slug,
        privImageId,
        { config, getUser: async () => viewer, loadProject, repo, store, now },
      );
      assert.equal(deniedGet.status, 404);
      assert.equal(deniedGet.headers.get("cache-control"), "private, no-store, max-age=0");
      assert.equal(deniedGet.headers.get("vary"), "Cookie");
    }

    // 9. GET PRIVATE image: invited user via ?invite=token gets 200, then 404 immediately after revocation
    const inviteGet = await handleGetProjectImage(
      new Request(`http://127.0.0.1/api/projects/${privateProj.slug}/images/${privImageId}?invite=tok_http_priv`),
      privateProj.slug,
      privImageId,
      { config, getUser: async () => invitee, loadProject, repo, store, now },
    );
    assert.equal(inviteGet.status, 200);
    assert.equal(inviteGet.headers.get("cache-control"), "private, no-store, max-age=0");

    activeInvite.revokedAt = new Date("2026-12-20T03:00:00Z");
    const revokedGet = await handleGetProjectImage(
      new Request(`http://127.0.0.1/api/projects/${privateProj.slug}/images/${privImageId}?invite=tok_http_priv`),
      privateProj.slug,
      privImageId,
      { config, getUser: async () => invitee, loadProject, repo, store, now },
    );
    assert.equal(revokedGet.status, 404);

    // 10. DELETE PRIVATE image by owner removes disk file and subsequent GET returns 404
    const delRes = await handleDeleteProjectImage(
      new Request(`http://127.0.0.1/api/projects/${privateProj.slug}/images/${privImageId}`, { method: "DELETE" }),
      privateProj.slug,
      privImageId,
      { config, getUser: async () => owner, loadProject, repo, store, now },
    );
    assert.equal(delRes.status, 200);
    assert.equal(fs.readdirSync(tmpDir).length, 0);

    const afterDelGet = await handleGetProjectImage(
      new Request(`http://127.0.0.1/api/projects/${privateProj.slug}/images/${privImageId}`),
      privateProj.slug,
      privImageId,
      { config, getUser: async () => owner, loadProject, repo, store, now },
    );
    assert.equal(afterDelGet.status, 404);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
