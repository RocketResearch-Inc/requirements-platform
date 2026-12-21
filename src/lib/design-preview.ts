export const looks = {
  townsquare: "Town Square (Primary)",
  baseline: "Classic Dark (Original)",
  ledger: "Community Ledger",
  market: "Editorial Marketplace",
  studio: "Calm Studio",
  bulletin: "Civic Bulletin (Compact Rail)",
  nightdesk: "Night Desk (Dark Feed)",
} as const;

export type Look = keyof typeof looks;

export const defaultLook: Look = "townsquare";

export const lookSummaries: Record<Look, string> = {
  townsquare: "Primary Requirements direction · daylight 3-col community stream & bottom action pills",
  baseline: "Original dark Tailwind UI",
  ledger: "Warm serif numbered reading column",
  market: "Full-width editorial print grid",
  studio: "Quiet dark compact workspace",
  bulletin: "Newsprint broadsheet · dense left voting rail · serif & monospace index",
  nightdesk: "Obsidian 3-column dark feed · electric teal signals · split detail workbench",
};

export const previewKey = "requirements:local-design:v1";

export function parseLook(value: string | null): Look {
  return value && Object.hasOwn(looks, value) ? (value as Look) : defaultLook;
}

export function isLoopback(hostname: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

// Runtime opt-in works with next start as well as next dev.
export function previewEnabled(appUrl: string, flag = process.env.REQUIREMENTS_DESIGN_PREVIEW) {
  return flag === "1" && isLoopback(new URL(appUrl).hostname);
}
