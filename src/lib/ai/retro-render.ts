import sharp from "sharp";
import { normalizeAvatarPng } from "../avatar-png.ts";
import { avatarTheme } from "./retro-themes.ts";

// Sample the center and channel median in each 3x3 neighborhood. This
// preserves narrow highlights without dithering across silhouette edges.
export async function renderRetroAvatar(png: Buffer, themeName?: string): Promise<Buffer> {
  const theme = avatarTheme(themeName);
  if (!theme || png.length > 4 * 1024 * 1024 || png.length < 33 ||
      png.toString("hex", 0, 16) !== "89504e470d0a1a0a0000000d49484452" ||
      png.readUInt32BE(16) !== 768 || png.readUInt32BE(20) !== 768) {
    throw new Error("Invalid generated avatar");
  }
  const source = sharp(png, { limitInputPixels: 768 * 768, failOn: "warning" });
  const meta = await source.metadata();
  if (meta.format !== "png" || (meta.pages ?? 1) !== 1) throw new Error("Invalid generated avatar");
  const pixels = await source.flatten({ background: theme.colors[0] }).resize(96, 96)
    .toColourspace("srgb").removeAlpha().raw().toBuffer();
  if (pixels.length !== 96 * 96 * 3) throw new Error("Invalid generated avatar");
  const palette = theme.colors.map(hex => Buffer.from(hex.slice(1), "hex"));
  const grid = Buffer.alloc(32 * 32 * 3);
  const counts = palette.map(() => 0);
  for (let i = 0; i < 1024; i++) {
    const base = (Math.floor(i / 32) * 3 * 96 + (i % 32) * 3) * 3;
    const [r, g, b] = [0, 1, 2].map(channel => {
      const samples = [];
      for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++)
        samples.push(pixels[base + (96 * y + x) * 3 + channel]);
      return 0.55 * samples[4] + 0.45 * samples.sort((a, b) => a - b)[4];
    });
    let best = 0, score = Infinity;
    palette.forEach(([red, green, blue], index) => {
      const d = 1.1 * (red - r) ** 2 + 1.4 * (green - g) ** 2 + (blue - b) ** 2;
      if (d < score) { best = index; score = d; }
    });
    counts[best]++;
    palette[best].copy(grid, i * 3);
  }
  if (Math.max(...counts) > 972) throw new Error("Blank pixel art");
  const output = await sharp(grid, { raw: { width: 32, height: 32, channels: 3 } })
    .resize(128, 128, { kernel: "nearest" }).png({ compressionLevel: 9 }).toBuffer();
  const url = normalizeAvatarPng("data:image/png;base64," + output.toString("base64"));
  if (!url) throw new Error("Invalid generated avatar");
  return Buffer.from(url.split(",")[1], "base64");
}
