/**
 * Pure, XML-safe SVG badge renderer and GitHub README Markdown snippet helper
 * for public non-draft GetReqs projects and accepted solutions.
 */

export interface ProjectBadgeInput {
  appName: string;
  status: "OPEN" | "EVALUATING" | "ACCEPTED" | string;
  requirementCount: number;
  mustHaveCount: number;
  acceptedMetMustCount?: number | null;
  acceptedMetTotalCount?: number | null;
}

export interface ProjectBadgeMarkdownInput {
  appUrl: string;
  appName: string;
  slug: string;
  label: string;
  proposalAnchorId?: string | null;
}

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function estimateTextWidth(text: string): number {
  // Deterministic compact width estimate for 11px Verdana/DejaVu Sans SVG badges.
  let width = 0;
  for (const ch of text) {
    if (ch === "i" || ch === "l" || ch === "I" || ch === "." || ch === " " || ch === "/") width += 4.2;
    else if (ch === "W" || ch === "M" || ch === "m" || ch === "w") width += 9.0;
    else if (/[A-Z]/.test(ch)) width += 7.4;
    else width += 6.4;
  }
  return Math.ceil(width);
}

export function resolveProjectBadgeContent(input: ProjectBadgeInput): {
  leftText: string;
  rightText: string;
  accentColor: string;
} {
  const leftText = input.appName.trim().slice(0, 24) || "GetReqs";

  if (input.status === "ACCEPTED") {
    if (typeof input.acceptedMetMustCount === "number" && input.mustHaveCount > 0) {
      return {
        leftText,
        rightText: `${input.acceptedMetMustCount}/${input.mustHaveCount} MUST met`,
        accentColor: "#10b981",
      };
    }
    if (typeof input.acceptedMetTotalCount === "number" && input.requirementCount > 0) {
      return {
        leftText,
        rightText: `${input.acceptedMetTotalCount}/${input.requirementCount} reqs met`,
        accentColor: "#10b981",
      };
    }
    return {
      leftText,
      rightText: "Accepted Solution",
      accentColor: "#10b981",
    };
  }

  if (input.status === "EVALUATING") {
    return {
      leftText,
      rightText: `Reviewing · ${input.requirementCount} reqs`,
      accentColor: "#0ea5e9",
    };
  }

  return {
    leftText,
    rightText: `Open Spec · ${input.requirementCount} reqs`,
    accentColor: "#0284c7",
  };
}

export function renderProjectBadgeSvg(input: ProjectBadgeInput): string {
  const { leftText, rightText, accentColor } = resolveProjectBadgeContent(input);
  const leftWidth = Math.max(58, estimateTextWidth(leftText) + 18);
  const rightWidth = Math.max(82, estimateTextWidth(rightText) + 18);
  const totalWidth = leftWidth + rightWidth;
  const leftX = Math.round(leftWidth / 2);
  const rightX = Math.round(leftWidth + rightWidth / 2);
  const safeLeft = escapeXml(leftText);
  const safeRight = escapeXml(rightText);
  const safeLabel = escapeXml(`${leftText}: ${rightText}`);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="22" role="img" aria-label="${safeLabel}">`,
    `<title>${safeLabel}</title>`,
    `<linearGradient id="gr-shine" x2="0" y2="100%">`,
    `<stop offset="0" stop-color="#ffffff" stop-opacity=".12"/>`,
    `<stop offset="1" stop-color="#000000" stop-opacity=".14"/>`,
    `</linearGradient>`,
    `<clipPath id="gr-clip"><rect width="${totalWidth}" height="22" rx="5" fill="#fff"/></clipPath>`,
    `<g clip-path="url(#gr-clip)">`,
    `<rect width="${leftWidth}" height="22" fill="#0f172a"/>`,
    `<rect x="${leftWidth}" width="${rightWidth}" height="22" fill="${accentColor}"/>`,
    `<rect width="${totalWidth}" height="22" fill="url(#gr-shine)"/>`,
    `</g>`,
    `<g fill="#ffffff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11" font-weight="600">`,
    `<text x="${leftX}" y="15" fill="#020617" fill-opacity=".35">${safeLeft}</text>`,
    `<text x="${leftX}" y="14">${safeLeft}</text>`,
    `<text x="${rightX}" y="15" fill="#020617" fill-opacity=".35">${safeRight}</text>`,
    `<text x="${rightX}" y="14">${safeRight}</text>`,
    `</g>`,
    `</svg>`,
  ].join("");
}

export function buildReadmeBadgeMarkdown(input: ProjectBadgeMarkdownInput): string {
  const origin = input.appUrl.replace(/\/+$/, "");
  const encodedSlug = encodeURIComponent(input.slug);
  const badgeUrl = `${origin}/projects/${encodedSlug}/badge.svg`;
  const anchor = input.proposalAnchorId ? `#${encodeURIComponent(input.proposalAnchorId)}` : "";
  const targetUrl = `${origin}/projects/${encodedSlug}${anchor}`;
  const cleanLabel = input.label.replace(/[\[\]\r\n]/g, "").trim() || input.appName;
  return `[![${cleanLabel}](${badgeUrl})](${targetUrl})`;
}
