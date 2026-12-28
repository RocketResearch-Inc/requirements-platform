/**
 * Pure, zero-dependency 8-bit pixel-art PNG encoder using Node's built-in zlib.
 *
 * Converts a validated palette-indexed pixel matrix (e.g. 16x16 or 24x24) into
 * a razor-sharp nearest-neighbor upscaled PNG Uint8Array that passes binary
 * magic-byte validation (`detectAllowedImageFormat`) and R2/local image upload.
 */

import { deflateSync } from "node:zlib";
import { sanitizeImageAltText } from "../images-service.ts";

export interface PixelArtGridSpec {
  size: number;
  palette: Record<string, string>;
  rows: string[];
  altText: string;
}

export interface ValidatePixelArtGridOptions {
  fallbackAltText?: string;
  /** Optional strict hex set (lowercase #rrggbb) enforced when the user chose a named palette. */
  allowedPaletteColors?: ReadonlySet<string>;
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Precomputed standard IEEE 802.3 CRC-32 table for PNG chunk checksums.
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const checksum = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, checksum, false);
  return chunk;
}

function parseHexRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

export function validatePixelArtGridSpec(
  raw: unknown,
  fallbackAltTextOrOptions: string | ValidatePixelArtGridOptions = "Retro 8-bit pixel art project illustration",
): { ok: true; spec: PixelArtGridSpec } | { ok: false; error: string } {
  const options: ValidatePixelArtGridOptions =
    typeof fallbackAltTextOrOptions === "string"
      ? { fallbackAltText: fallbackAltTextOrOptions }
      : fallbackAltTextOrOptions;
  const fallbackAltText = options.fallbackAltText ?? "Retro 8-bit pixel art project illustration";

  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Pixel art response must be a JSON object." };
  }
  const obj = raw as Record<string, unknown>;
  const rawPalette = obj.palette;
  const rawRows = obj.rows;

  if (!rawPalette || typeof rawPalette !== "object" || Array.isArray(rawPalette)) {
    return { ok: false, error: "Pixel art palette must be a key-to-hex map." };
  }
  if (!Array.isArray(rawRows) || rawRows.length < 16 || rawRows.length > 32) {
    return { ok: false, error: "Pixel art rows must contain between 16 and 32 rows." };
  }

  const palette: Record<string, string> = {};
  for (const [key, val] of Object.entries(rawPalette as Record<string, unknown>)) {
    if (key.length !== 1 || /\s/.test(key)) {
      return { ok: false, error: "Pixel art palette keys must be single non-whitespace characters." };
    }
    if (typeof val !== "string" || !HEX_COLOR_RE.test(val.trim())) {
      return { ok: false, error: "Pixel art palette values must be valid #RRGGBB hex colors." };
    }
    palette[key] = val.trim().toLowerCase();
    if (Object.keys(palette).length > 24) {
      return { ok: false, error: "Pixel art palette exceeds maximum of 24 colors." };
    }
  }

  const paletteKeys = Object.keys(palette);
  if (paletteKeys.length < 2) {
    return { ok: false, error: "Pixel art palette must contain at least 2 valid #RRGGBB hex colors." };
  }
  const bgKey = palette["."] ? "." : paletteKeys[0]!;
  const bgHex = palette[bgKey]!;

  // Strict grid validation: reject ragged widths, unknown keys, blank grids,
  // or off-palette colors so broken provider outputs refund the user's quota.
  const size = rawRows.length;
  const rows: string[] = [];
  const usedHexes = new Set<string>();
  let nonBgPixels = 0;

  for (let y = 0; y < size; y++) {
    const row = rawRows[y];
    if (typeof row !== "string") {
      return { ok: false, error: "Every pixel art row must be a string." };
    }
    const trimmed = row.replace(/\s+/g, "");
    if (trimmed.length !== size) {
      return {
        ok: false,
        error: `Malformed pixel art grid: row ${y + 1} has width ${trimmed.length}, expected ${size}.`,
      };
    }
    for (let x = 0; x < size; x++) {
      const ch = trimmed[x]!;
      const hex = palette[ch];
      if (!hex) {
        return {
          ok: false,
          error: `Malformed pixel art grid: unknown palette key "${ch}" at row ${y + 1}, col ${x + 1}.`,
        };
      }
      if (options.allowedPaletteColors && !options.allowedPaletteColors.has(hex)) {
        return {
          ok: false,
          error: `Pixel art color ${hex} does not match the selected palette.`,
        };
      }
      usedHexes.add(hex);
      if (hex !== bgHex) {
        nonBgPixels++;
      }
    }
    rows.push(trimmed);
  }

  const totalPixels = size * size;
  if (usedHexes.size < 2 || nonBgPixels / totalPixels < 0.05) {
    return {
      ok: false,
      error: "Generated pixel art was blank or had insufficient visual detail.",
    };
  }

  const rawAlt = typeof obj.altText === "string" ? sanitizeImageAltText(obj.altText) : "";
  const altText = (rawAlt.length >= 3 ? rawAlt : sanitizeImageAltText(fallbackAltText)).slice(0, 200);

  return {
    ok: true,
    spec: {
      size,
      palette,
      rows,
      altText: altText.length >= 3 ? altText : "Retro 8-bit pixel art project illustration",
    },
  };
}

/**
 * Encodes a validated pixel-art matrix as an uncompressed-filter RGB PNG
 * upscaled via nearest-neighbor so every pixel stays razor-sharp.
 */
export function encodePixelArtPng(spec: PixelArtGridSpec, options?: { targetSize?: number }): Uint8Array {
  const targetSize = Math.max(128, Math.min(512, options?.targetSize ?? 384));
  const scale = Math.max(4, Math.floor(targetSize / spec.size));
  const width = spec.size * scale;
  const height = spec.size * scale;

  const rgbLookup = new Map<string, [number, number, number]>();
  for (const [k, hex] of Object.entries(spec.palette)) {
    rgbLookup.set(k, parseHexRgb(hex));
  }
  const fallbackRgb = rgbLookup.get(".") ?? rgbLookup.values().next().value ?? ([15, 23, 42] as [number, number, number]);

  // Each scanline has 1 filter byte (0 = None) + width * 3 RGB bytes.
  const stride = 1 + width * 3;
  const rawScanlines = new Uint8Array(stride * height);

  for (let gy = 0; gy < spec.size; gy++) {
    const row = spec.rows[gy] ?? "";
    // Build one upscaled scanline for this grid row, then copy it `scale` times.
    const line = new Uint8Array(stride);
    line[0] = 0;
    for (let gx = 0; gx < spec.size; gx++) {
      const rgb = rgbLookup.get(row[gx] ?? ".") ?? fallbackRgb;
      const startX = gx * scale;
      for (let dx = 0; dx < scale; dx++) {
        const offset = 1 + (startX + dx) * 3;
        line[offset] = rgb[0];
        line[offset + 1] = rgb[1];
        line[offset + 2] = rgb[2];
      }
    }
    for (let dy = 0; dy < scale; dy++) {
      rawScanlines.set(line, (gy * scale + dy) * stride);
    }
  }

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = 2; // Truecolor RGB
  ihdr[10] = 0; // Deflate compression
  ihdr[11] = 0; // Adaptive filter method 0
  ihdr[12] = 0; // Non-interlaced

  const compressed = deflateSync(rawScanlines, { level: 9 });
  const ihdrChunk = makePngChunk("IHDR", ihdr);
  const idatChunk = makePngChunk("IDAT", new Uint8Array(compressed));
  const iendChunk = makePngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(
    PNG_SIGNATURE.length + ihdrChunk.length + idatChunk.length + iendChunk.length,
  );
  let offset = 0;
  out.set(PNG_SIGNATURE, offset);
  offset += PNG_SIGNATURE.length;
  out.set(ihdrChunk, offset);
  offset += ihdrChunk.length;
  out.set(idatChunk, offset);
  offset += idatChunk.length;
  out.set(iendChunk, offset);
  return out;
}

/**
 * Deterministic 32x32 retro pixel-art emblem generator used by the mock provider
 * and offline unit tests (never used in production unless mock is explicitly enabled
 * outside NODE_ENV=production).
 */
export function buildMockPixelArtGrid(seedText: string): PixelArtGridSpec {
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i++) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }

  const accentPalettes: ReadonlyArray<Record<string, string>> = [
    { ".": "#0b1120", b: "#1e293b", a: "#38bdf8", c: "#34d399", h: "#f8fafc", d: "#0f172a" },
    { ".": "#120c24", b: "#2e1065", a: "#a78bfa", c: "#f472b6", h: "#fef08a", d: "#1e1b4b" },
    { ".": "#0c1914", b: "#14532d", a: "#34d399", c: "#fbbf24", h: "#ecfdf5", d: "#052e16" },
    { ".": "#1c120c", b: "#431407", a: "#fb923c", c: "#38bdf8", h: "#fff7ed", d: "#29150c" },
  ];
  const palette = accentPalettes[hash % accentPalettes.length]!;

  // Symmetrical 32x32 retro emblem framed in a crisp arcade tile (16x16 motif doubled smoothly with bevel).
  const rows: string[] = [];
  for (let y = 0; y < 32; y++) {
    let leftHalf = "";
    for (let x = 0; x < 16; x++) {
      if (y <= 1 || y >= 30 || x <= 1) {
        leftHalf += ".";
      } else if (y <= 3 || y >= 28 || x <= 3) {
        leftHalf += "b";
      } else if (y <= 5 || y >= 26 || x <= 5) {
        leftHalf += "d";
      } else {
        const bx = Math.floor((x - 6) / 2);
        const by = Math.floor((y - 6) / 2);
        const bitIndex = (by * 5 + bx) % 29;
        const active = ((hash >>> bitIndex) & 1) === 1 || (bx === 4 && by >= 3 && by <= 6);
        if (!active) {
          leftHalf += "d";
        } else if (y <= 11) {
          leftHalf += "h";
        } else if ((bx + by) % 2 === 0) {
          leftHalf += "a";
        } else {
          leftHalf += "c";
        }
      }
    }
    const rightHalf = leftHalf.split("").reverse().join("");
    rows.push(leftHalf + rightHalf);
  }

  const cleanedTopic = sanitizeImageAltText(seedText).slice(0, 90);
  const altText = cleanedTopic
    ? `Retro 8-bit pixel art icon representing ${cleanedTopic}`
    : "Retro 8-bit pixel art project emblem";

  return {
    size: 32,
    palette,
    rows,
    altText,
  };
}
