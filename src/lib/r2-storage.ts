/**
 * Zero-dependency S3-compatible Cloudflare R2 client using AWS Signature Version 4
 * over Node's built-in `node:crypto` + `fetch`.
 *
 * Mirrors Compair Cloud's Render R2 environment convention:
 * - R2_BUCKET
 * - R2_ACCESS_KEY_ID
 * - R2_SECRET_ACCESS_KEY
 * - R2_ENDPOINT_URL (or R2_ACCOUNT_ID -> https://<accountId>.r2.cloudflarestorage.com)
 * - R2_KEY_PREFIX (optional, default "project-images")
 *
 * Security invariants:
 * - Objects stay PRIVATE in R2; every browser read goes through GetReqs's
 *   authenticated `/api/projects/[slug]/images/[imageId]` route with `no-store`.
 * - Storage keys are strictly validated via `isValidStorageKey()` (`img_<32hex>.<ext>`).
 */

import { createHash, createHmac } from "node:crypto";
import { isValidStorageKey, type BinaryImageStore } from "./image-storage.ts";

export interface R2StorageConfig {
  bucket: string;
  endpointUrl: string;
  accessKeyId: string;
  secretAccessKey: string;
  keyPrefix?: string;
}

const EXT_TO_CONTENT_TYPE: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function encodeS3Path(objectPath: string): string {
  return objectPath
    .split("/")
    .map((segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join("/");
}

export function resolveR2ConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): R2StorageConfig {
  const bucket = env.R2_BUCKET?.trim() ?? "";
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim() ?? "";
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim() ?? "";
  const rawEndpoint = env.R2_ENDPOINT_URL?.trim() ?? "";
  const accountId = env.R2_ACCOUNT_ID?.trim() ?? "";

  if (!bucket || !accessKeyId || !secretAccessKey) {
    throw new Error("R2 storage requires R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY.");
  }

  let endpointUrl = rawEndpoint;
  if (!endpointUrl) {
    if (!accountId || !/^[a-f0-9]{16,64}$/i.test(accountId)) {
      throw new Error("R2 storage requires R2_ENDPOINT_URL or a valid R2_ACCOUNT_ID.");
    }
    endpointUrl = `https://${accountId}.r2.cloudflarestorage.com`;
  }

  const parsed = new URL(endpointUrl);
  if (parsed.protocol !== "https:") {
    throw new Error("R2_ENDPOINT_URL must use https://.");
  }

  const rawPrefix = (env.R2_KEY_PREFIX ?? "project-images").trim().replace(/^\/+|\/+$/g, "");
  if (rawPrefix && !/^[A-Za-z0-9/_-]+$/.test(rawPrefix)) {
    throw new Error("R2_KEY_PREFIX contains unsafe characters.");
  }

  return {
    bucket,
    endpointUrl: parsed.origin,
    accessKeyId,
    secretAccessKey,
    keyPrefix: rawPrefix || "project-images",
  };
}

export function signR2Request(params: {
  method: "GET" | "PUT" | "DELETE";
  url: URL;
  accessKeyId: string;
  secretAccessKey: string;
  payload?: Uint8Array;
  contentType?: string;
  now?: Date;
}): Record<string, string> {
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date());
  const region = "auto";
  const service = "s3";
  const payloadHash = sha256Hex(params.payload ?? new Uint8Array());

  const headersToSign: Array<[string, string]> = [
    ["host", params.url.host],
    ["x-amz-content-sha256", payloadHash],
    ["x-amz-date", amzDate],
  ];
  if (params.contentType) {
    headersToSign.push(["content-type", params.contentType]);
  }
  headersToSign.sort((a, b) => a[0].localeCompare(b[0]));

  const canonicalHeaders = headersToSign.map(([k, v]) => `${k}:${v}\n`).join("");
  const signedHeaders = headersToSign.map(([k]) => k).join(";");
  const canonicalRequest = [
    params.method,
    params.url.pathname,
    params.url.searchParams.toString(),
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${params.secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");

  const authHeader = `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const out: Record<string, string> = {
    Authorization: authHeader,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };
  if (params.contentType) {
    out["content-type"] = params.contentType;
  }
  return out;
}

export function createR2ImageStore(
  config: R2StorageConfig,
  fetchImpl: typeof fetch = fetch,
): BinaryImageStore {
  const prefix = (config.keyPrefix ?? "project-images").replace(/^\/+|\/+$/g, "");

  function objectUrl(storageKey: string): URL {
    if (!isValidStorageKey(storageKey)) {
      throw new Error("Invalid image storage key.");
    }
    const keyPath = prefix ? `${config.bucket}/${prefix}/${storageKey}` : `${config.bucket}/${storageKey}`;
    return new URL(`/${encodeS3Path(keyPath)}`, config.endpointUrl);
  }

  return {
    async write(storageKey, bytes) {
      const url = objectUrl(storageKey);
      const ext = storageKey.split(".").pop() ?? "";
      const contentType = EXT_TO_CONTENT_TYPE[ext] ?? "application/octet-stream";
      const headers = signR2Request({
        method: "PUT",
        url,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payload: bytes,
        contentType,
      });
      const res = await fetchImpl(url, {
        method: "PUT",
        headers,
        body: Buffer.from(bytes),
      });
      if (!res.ok) {
        throw new Error(`R2 upload failed with HTTP ${res.status}.`);
      }
    },

    async read(storageKey) {
      const url = objectUrl(storageKey);
      const headers = signR2Request({
        method: "GET",
        url,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      });
      const res = await fetchImpl(url, { method: "GET", headers });
      if (res.status === 404) {
        return null;
      }
      if (!res.ok) {
        throw new Error(`R2 read failed with HTTP ${res.status}.`);
      }
      return new Uint8Array(await res.arrayBuffer());
    },

    async remove(storageKey) {
      const url = objectUrl(storageKey);
      const headers = signR2Request({
        method: "DELETE",
        url,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      });
      const res = await fetchImpl(url, { method: "DELETE", headers });
      if (res.status === 404 || res.ok) {
        return;
      }
      throw new Error(`R2 delete failed with HTTP ${res.status}.`);
    },
  };
}
