import { createHash, createHmac } from "node:crypto";

// Separate indexes for high-entropy codes and low-entropy addresses. Do not log either.
export function invitationAddressTag(email: string, key: string | undefined): string {
  if (!key || key.trim().length < 32) throw new Error("Invitation service unavailable.");
  return createHmac("sha256", key).update("reqcore.invite.address.v1\0")
    .update(email.trim().toLowerCase()).digest("hex");
}

export function invitationDigest(code: unknown): string | null {
  if (typeof code !== "string" || code.length !== 43 || !/^[A-Za-z0-9_-]{43}$/.test(code)) return null;
  return createHash("sha256").update("reqcore.invite.code.v1\0").update(code).digest("hex");
}

export async function readInvitationBody(request: Request): Promise<Record<string, unknown> | null> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  try {
    const buffer = new Uint8Array(2048);
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.length > buffer.length) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, size);
      size += value.length;
    }
    const parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer.subarray(0, size)));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}
