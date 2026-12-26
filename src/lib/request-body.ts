/**
 * Streaming byte-bounded JSON body reader for API mutation routes.
 * Prevents unauthenticated or oversized chunked payloads from exhausting Node memory.
 */

const DEFAULT_MAX_BYTES = 64 * 1024;

export type BoundedJsonResult =
  | { ok: true; value: unknown }
  | { ok: false; status: 400 | 413; error: string };

export async function readBoundedJsonBody(
  request: Pick<Request, "headers" | "body" | "text">,
  options?: { maxBytes?: number; allowEmptyObject?: boolean },
): Promise<BoundedJsonResult> {
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const oversized: BoundedJsonResult = { ok: false, status: 413, error: "Request body is too large." };

  const rawLength = request.headers.get("content-length");
  if (rawLength !== null) {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return oversized;
    }
  }

  let text = "";
  if (request.body && typeof request.body.getReader === "function") {
    const reader = request.body.getReader();
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let total = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.byteLength;
        if (total > maxBytes) {
          void reader.cancel().catch(() => {});
          return oversized;
        }
        text += decoder.decode(chunk.value, { stream: true });
      }
      text += decoder.decode();
    } catch {
      return { ok: false, status: 400, error: "Invalid UTF-8 JSON body." };
    } finally {
      reader.releaseLock();
    }
  } else {
    try {
      text = await request.text();
    } catch {
      return { ok: false, status: 400, error: "Invalid JSON body." };
    }
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      return oversized;
    }
  }

  if (options?.allowEmptyObject && text.trim() === "") {
    return { ok: true, value: {} };
  }

  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body." };
  }
}
