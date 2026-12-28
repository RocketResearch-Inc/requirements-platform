import { buildPaletteKeyMap, type RetroPixelPalette } from "./palettes.ts";

// Only bounded drawing data crosses the provider boundary. Never interpret
// paths, HTML, URLs, arbitrary colors, code or model-supplied pixel buffers.
const shapes = ["rect", "round", "oval", "diamond", "up", "down", "left", "right", "line"] as const;
const inks = { dark: "d", frame: "f", shadow: "s", main: "a", accent: "b", light: "h", cut: "." } as const;
const coord = { type: "integer", minimum: 0, maximum: 31 };
const fields = {
  shape: { type: "string", enum: shapes },
  ink: { type: "string", enum: Object.keys(inks) },
  x1: coord, y1: coord, x2: coord, y2: coord, mirror: { type: "boolean" },
};
const keys = Object.keys(fields);
const MAX_LAYERS = 22;
export const AVATAR_SCENE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["layers", "altText"],
  properties: {
    layers: {
      type: "array", minItems: 2, maxItems: MAX_LAYERS,
      items: { type: "object", additionalProperties: false, properties: fields, required: keys },
    },
    altText: { type: "string" },
  },
};

export const AVATAR_SCENE_PROMPT = [
  "Design a distinctive 32x32 pixel-art profile avatar. Return JSON only: {layers:[...],altText:one short sentence}. Never return rows or a palette.",
  'Each layer looks like {"shape":"oval","ink":"main","x1":5,"y1":6,"x2":26,"y2":26,"mirror":false}.',
  "Use 10-18 layers from back to front. Coordinates are integers 0..31, origin top left, y increases down. Two inclusive opposite corners of a filled bounding box, or endpoints for a thin line.",
  "Shape: rect, round (rounded box), oval, diamond, up/down/left/right (triangles pointing that way), line. mirror:true ALSO draws a reflected copy across the vertical center. Use this for paired eyes, ears or wings drawn on the left.",
  "Ink: dark=d, frame=f, shadow=s, main=a, accent=b, light=h, cut=. (erase). Background is already dark. No text, border or full canvas fill.",
  "Create a bold readable silhouette spanning about 23 pixels inside the circular crop. Layer shadow, main color, distinctive features and tiny highlights. Use contrasting details, not generic faces. Respect the subject and requested orientation.",
].join("\n");

type Shape = typeof shapes[number];
type Layer = { shape: Shape; ink: keyof typeof inks; x1: number; y1: number; x2: number; y2: number; mirror: boolean };
function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function validLayer(v: unknown): v is Layer {
  return record(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k)) &&
    typeof v.shape === "string" && shapes.some(s => s === v.shape) &&
    typeof v.ink === "string" && Object.hasOwn(inks, v.ink) && typeof v.mirror === "boolean" &&
    [v.x1, v.y1, v.x2, v.y2].every(n => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 31);
}

// Evaluate filled shapes at pixel centers. Degenerate boxes are valid, including
// one-pixel eyes. Line interpolation takes at most 32 samples in any direction.
function paint(layer: Layer, pixels: string[][]) {
  const { shape, ink, x1, y1, x2, y2, mirror } = layer;
  function plot(x: number, y: number) {
    pixels[y]![x] = inks[ink];
    if (mirror) pixels[y]![31 - x] = inks[ink];
  }
  const dx = x2 - x1, dy = y2 - y1;
  if (shape === "line") {
    const steps = Math.max(1, Math.abs(dx), Math.abs(dy));
    for (let i = 0; i <= steps; i++) plot(Math.round(x1 + i * dx / steps), Math.round(y1 + i * dy / steps));
    return;
  }
  const w = Math.abs(dx) + 1, h = Math.abs(dy) + 1;
  const radius = Math.min(3, w / 2, h / 2);
  for (let y = Math.min(y1, y2); y <= Math.max(y1, y2); y++) {
    for (let x = Math.min(x1, x2); x <= Math.max(x1, x2); x++) {
      const u = (2 * x - x1 - x2) / w, v = (2 * y - y1 - y2) / h;
      const a = Math.abs(u), b = Math.abs(v);
      const rx = Math.max(0, radius - (1 - a) * w / 2);
      const ry = Math.max(0, radius - (1 - b) * h / 2);
      if (shape === "rect" || (shape === "round" && rx * rx + ry * ry <= radius * radius) ||
          (shape === "oval" && u * u + v * v <= 1) || (shape === "diamond" && a + b <= 1) ||
          (shape === "up" && 2 * a <= 1 + v) || (shape === "down" && 2 * a <= 1 - v) ||
          (shape === "left" && 2 * b <= 1 + u) || (shape === "right" && 2 * b <= 1 - u)) plot(x, y);
    }
  }
}

export function renderAvatarScene(raw: unknown, theme: RetroPixelPalette) {
  if (!record(raw) || Object.keys(raw).length !== 2 || !Object.hasOwn(raw, "layers") ||
      !Object.hasOwn(raw, "altText") || typeof raw.altText !== "string" || raw.altText.length > 300 ||
      !Array.isArray(raw.layers) || raw.layers.length < 2 || raw.layers.length > MAX_LAYERS) {
    throw new Error("Malformed pixel art grid: invalid avatar scene.");
  }
  const pixels = Array.from({ length: 32 }, () => Array<string>(32).fill("."));
  for (const layer of raw.layers) {
    if (!validLayer(layer)) throw new Error("Malformed pixel art grid: invalid avatar layer.");
    paint(layer, pixels);
  }
  // No credit for a featureless block, dark-on-dark art, or a drawing outside
  // the visible circle. The shared grid validator also checks total coverage.
  const visible = new Set<string>();
  let bright = 0;
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
    if ((x - 15.5) ** 2 + (y - 15.5) ** 2 > 16 ** 2) continue;
    const key = pixels[y]![x]!;
    if (key !== ".") visible.add(key);
    if ("abh".includes(key)) bright++;
  }
  if (visible.size < 2 || bright < 16) throw new Error("Generated pixel art has insufficient visual detail.");
  return { palette: buildPaletteKeyMap(theme), rows: pixels.map(row => row.join("")), altText: raw.altText };
}
