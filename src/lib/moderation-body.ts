// Keep even chunked requests bounded before materializing potentially sensitive text.
const limit = 16 * 1024;

export async function readModerationBody(request: Request): Promise<
  { ok: true; value: unknown } | { ok: false; status: 400 | 413; error: string }
> {
  const oversized = { ok: false, status: 413, error: "Report payload too large." } as const;
  if (Number(request.headers.get("content-length")) > limit) return oversized;
  const reader = request.body?.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (reader) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        void reader.cancel().catch(() => {});
        return oversized;
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
    return { ok: true, value: JSON.parse(text + decoder.decode()) };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON payload." };
  } finally {
    reader?.releaseLock();
  }
}
