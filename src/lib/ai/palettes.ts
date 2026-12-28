/**
 * Shared browser- and server-safe 8-bit color palettes so the UI palette
 * selector and the AI pixel-grid prompt/validator enforce identical hex colors.
 */

export interface RetroPixelPalette {
  readonly name: string;
  readonly bg: string;
  readonly frame: string;
  readonly fill: string;
  readonly primary: string;
  readonly secondary: string;
  readonly highlight: string;
  readonly shadow: string;
}

export const RETRO_AVATAR_PALETTES: readonly RetroPixelPalette[] = [
  {
    name: "Arcade Cyan",
    bg: "#0b1120",
    frame: "#1e293b",
    fill: "#0f172a",
    primary: "#38bdf8",
    secondary: "#34d399",
    highlight: "#f8fafc",
    shadow: "#0284c7",
  },
  {
    name: "Synth Violet",
    bg: "#120c24",
    frame: "#2e1065",
    fill: "#1e1b4b",
    primary: "#a78bfa",
    secondary: "#f472b6",
    highlight: "#fef08a",
    shadow: "#7c3aed",
  },
  {
    name: "Emerald CRT",
    bg: "#0c1914",
    frame: "#14532d",
    fill: "#052e16",
    primary: "#34d399",
    secondary: "#fbbf24",
    highlight: "#ecfdf5",
    shadow: "#059669",
  },
  {
    name: "Sunset Ember",
    bg: "#1c120c",
    frame: "#431407",
    fill: "#29150c",
    primary: "#fb923c",
    secondary: "#38bdf8",
    highlight: "#fff7ed",
    shadow: "#ea580c",
  },
] as const;

export function resolveRequestedPalette(styleHint: string | undefined): RetroPixelPalette | null {
  if (!styleHint) return null;
  const normalized = styleHint.trim().toLowerCase();
  if (!normalized) return null;
  return (
    RETRO_AVATAR_PALETTES.find(
      (p) => normalized === p.name.toLowerCase() || normalized.includes(p.name.toLowerCase()),
    ) ?? null
  );
}

export function buildPaletteKeyMap(palette: RetroPixelPalette): Record<string, string> {
  return {
    ".": palette.bg,
    d: palette.fill,
    f: palette.frame,
    s: palette.shadow,
    a: palette.primary,
    b: palette.secondary,
    h: palette.highlight,
  };
}

export function getPaletteHexSet(palette: RetroPixelPalette): ReadonlySet<string> {
  return new Set(Object.values(buildPaletteKeyMap(palette)).map((hex) => hex.toLowerCase()));
}
