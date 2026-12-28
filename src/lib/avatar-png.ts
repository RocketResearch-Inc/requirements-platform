import { crc32, deflateSync, inflateSync } from "node:zlib";
import { isSafeAvatarPngDataUrl } from "./profile-service.ts";

// Accept only small, noninterlaced, 8-bit RGB/RGBA PNGs. Keep browser
// encoder metadata and arbitrary trailing data out of public profiles.
export function normalizeAvatarPng(raw: string): string | null {
  if (!isSafeAvatarPngDataUrl(raw)) return null;
  const bytes = Buffer.from(raw.slice(raw.indexOf(",") + 1), "base64");
  const side = bytes.readUInt32BE(16);
  const stride = 1 + side * (bytes[25] === 2 ? 3 : 4);
  const blocks: Buffer[] = [];
  for (let i = 8; i < bytes.length;) {
    if (i + 12 > bytes.length) return null;
    const end = i + 8 + bytes.readUInt32BE(i);
    if (end + 4 > bytes.length || crc32(bytes.subarray(i + 4, end)) !== bytes.readUInt32BE(end)) return null;
    const type = bytes.toString("latin1", i + 4, i + 8);
    if (type === "IHDR" && i === 8) {
      // Already checked by the shared header validator.
    } else if (type === "IDAT") {
      blocks.push(bytes.subarray(i + 8, end));
    } else if (type === "IEND") {
      if (end + 4 !== bytes.length || end !== i + 8) return null;
    } else if (!["sRGB", "gAMA", "cHRM", "pHYs", "iCCP", "sBIT", "tEXt", "iTXt", "zTXt"].includes(type)) {
      return null;
    }
    i = end + 4;
  }
  if (!blocks.length || bytes.toString("latin1", bytes.length - 8, bytes.length - 4) !== "IEND") return null;
  try {
    const rows = inflateSync(Buffer.concat(blocks), { maxOutputLength: side * stride });
    if (rows.length !== side * stride) return null;
    for (let i = 0; i < rows.length; i += stride) if (rows[i]! > 4) return null;
    const data = deflateSync(rows, { level: 9 });
    const idat = Buffer.alloc(data.length + 12);
    idat.writeUInt32BE(data.length, 0);
    idat.write("IDAT", 4);
    data.copy(idat, 8);
    idat.writeUInt32BE(crc32(idat.subarray(4, -4)), idat.length - 4);
    const clean = Buffer.concat([bytes.subarray(0, 33), idat, bytes.subarray(-12)]);
    const url = "data:image/png;base64," + clean.toString("base64");
    return isSafeAvatarPngDataUrl(url) ? url : null;
  } catch {
    return null;
  }
}
