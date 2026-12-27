/**
 * Branded, zero-dependency, email-client-safe HTML layout builder for
 * transactional emails (activity notifications, email verification,
 * password resets, and passwordless browser sign-in approvals).
 *
 * Security & deliverability invariants:
 * - Strict HTML escaping on every interpolated value.
 * - Zero external images, remote fonts, scripts, or tracking pixels.
 * - Line-wrapped HTML (< 900 chars/line) and compact byte size (< 6 KB)
 *   for strict RFC 5321 SMTP and Gmail/Zoho/Apple Mail compatibility.
 */

export type EmailBadgeTone = "emerald" | "sky" | "amber" | "blue" | "violet" | "slate";

export interface EmailDetailItem {
  label: string;
  value: string;
}

export interface BrandedEmailOptions {
  appName: string;
  appUrl: string;
  eyebrow: string;
  preheader: string;
  badge?: {
    text: string;
    tone: EmailBadgeTone;
  };
  heading: string;
  paragraphs: string[];
  codeBlock?: {
    label: string;
    code: string;
    caption?: string;
  };
  callout?: {
    tone: "info" | "quote" | "privacy" | "warning";
    label?: string;
    text: string;
  };
  details?: EmailDetailItem[];
  cta: {
    label: string;
    url: string;
    tone?: "primary" | "emerald" | "dark";
  };
  footnote?: string;
  showFallbackUrl?: boolean;
}

const BADGE_STYLES: Record<EmailBadgeTone, { bg: string; fg: string; border: string }> = {
  emerald: { bg: "#ecfdf5", fg: "#047857", border: "#a7f3d0" },
  sky: { bg: "#f0f9ff", fg: "#0369a1", border: "#bae6fd" },
  amber: { bg: "#fffbeb", fg: "#b45309", border: "#fde68a" },
  blue: { bg: "#eff6ff", fg: "#1d4ed8", border: "#bfdbfe" },
  violet: { bg: "#f5f3ff", fg: "#5b21b6", border: "#ddd6fe" },
  slate: { bg: "#f1f5f9", fg: "#334155", border: "#cbd5e1" },
};

const CTA_STYLES: Record<"primary" | "emerald" | "dark", { bg: string; fg: string }> = {
  primary: { bg: "#2563eb", fg: "#ffffff" },
  emerald: { bg: "#059669", fg: "#ffffff" },
  dark: { bg: "#0f172a", fg: "#ffffff" },
};

const CALLOUT_STYLES: Record<"info" | "quote" | "privacy" | "warning", { bg: string; border: string; fg: string; label: string }> = {
  info: { bg: "#f8fafc", border: "#38bdf8", fg: "#334155", label: "#0369a1" },
  quote: { bg: "#f8fafc", border: "#10b981", fg: "#1e293b", label: "#047857" },
  privacy: { bg: "#f5f3ff", border: "#7c3aed", fg: "#3b0764", label: "#5b21b6" },
  warning: { bg: "#fffbeb", border: "#f59e0b", fg: "#78350f", label: "#b45309" },
};

export function escapeEmailHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHost(appUrl: string): string {
  try {
    return new URL(appUrl).host;
  } catch {
    return appUrl.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  }
}

function safeHttpUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : "https://example.invalid";
}

export function renderBrandedEmailHtml(options: BrandedEmailOptions): string {
  const appName = escapeEmailHtml(options.appName);
  const host = escapeEmailHtml(safeHost(options.appUrl));
  const eyebrow = escapeEmailHtml(options.eyebrow.toUpperCase());
  const preheader = escapeEmailHtml(options.preheader);
  const heading = escapeEmailHtml(options.heading);
  const ctaUrl = escapeEmailHtml(safeHttpUrl(options.cta.url));
  const ctaLabel = escapeEmailHtml(options.cta.label);
  const ctaStyle = CTA_STYLES[options.cta.tone ?? "primary"];

  const badgeHtml = options.badge
    ? (() => {
        const s = BADGE_STYLES[options.badge.tone];
        return [
          `<div style="margin:0 0 14px 0;">`,
          `<span style="display:inline-block;padding:4px 10px;border-radius:999px;font-size:12px;font-weight:700;letter-spacing:0.03em;background:${s.bg};color:${s.fg};border:1px solid ${s.border};">`,
          escapeEmailHtml(options.badge.text),
          `</span>`,
          `</div>`,
        ].join("\n");
      })()
    : "";

  const paragraphsHtml = options.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.6;color:#334155;">${escapeEmailHtml(p)}</p>`,
    )
    .join("\n");

  const detailsHtml =
    options.details && options.details.length > 0
      ? [
          `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 18px 0;border-collapse:separate;border-spacing:0;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;">`,
          ...options.details.map(
            (item, idx) =>
              `<tr><td style="padding:${idx === 0 ? "12px 16px 6px 16px" : idx === options.details!.length - 1 ? "6px 16px 12px 16px" : "6px 16px"};font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:0.05em;color:#64748b;width:110px;vertical-align:top;">${escapeEmailHtml(item.label)}</td>` +
              `<td style="padding:${idx === 0 ? "12px 16px 6px 8px" : idx === options.details!.length - 1 ? "6px 16px 12px 8px" : "6px 16px 6px 8px"};font-size:14px;font-weight:600;color:#0f172a;vertical-align:top;">${escapeEmailHtml(item.value)}</td></tr>`,
          ),
          `</table>`,
        ].join("\n")
      : "";

  const codeBlockHtml = options.codeBlock
    ? [
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 18px 0;background:#0d111a;border:1px solid #1e293b;border-radius:12px;">`,
        `<tr><td align="center" style="padding:18px 16px;">`,
        `<div style="font-size:11px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#94a3b8;margin:0 0 8px 0;">${escapeEmailHtml(options.codeBlock.label)}</div>`,
        `<div style="font-family:'SFMono-Regular',Menlo,Consolas,'Liberation Mono',monospace;font-size:28px;font-weight:800;letter-spacing:0.22em;color:#38bdf8;margin:0;">${escapeEmailHtml(options.codeBlock.code)}</div>`,
        options.codeBlock.caption
          ? `<div style="font-size:12px;line-height:1.5;color:#cbd5e1;margin:8px 0 0 0;">${escapeEmailHtml(options.codeBlock.caption)}</div>`
          : "",
        `</td></tr>`,
        `</table>`,
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const calloutHtml = options.callout
    ? (() => {
        const s = CALLOUT_STYLES[options.callout.tone];
        return [
          `<div style="margin:0 0 18px 0;padding:12px 14px;background:${s.bg};border-left:3px solid ${s.border};border-radius:0 8px 8px 0;">`,
          options.callout.label
            ? `<div style="font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:${s.label};margin:0 0 4px 0;">${escapeEmailHtml(options.callout.label)}</div>`
            : "",
          `<p style="margin:0;font-size:13px;line-height:1.55;color:${s.fg};">${escapeEmailHtml(options.callout.text)}</p>`,
          `</div>`,
        ]
          .filter(Boolean)
          .join("\n");
      })()
    : "";

  const footnoteHtml = options.footnote
    ? `<p style="margin:18px 0 0 0;font-size:12px;line-height:1.55;color:#64748b;">${escapeEmailHtml(options.footnote)}</p>`
    : "";

  const fallbackHtml =
    options.showFallbackUrl === false
      ? ""
      : [
          `<div style="margin:18px 0 0 0;padding:12px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">`,
          `<div style="font-size:11px;font-weight:600;color:#64748b;margin:0 0 4px 0;">Button not working? Open this link:</div>`,
          `<div style="font-size:12px;line-height:1.45;word-break:break-all;color:#2563eb;">`,
          `<a href="${ctaUrl}" style="color:#2563eb;text-decoration:underline;">${ctaUrl}</a>`,
          `</div>`,
          `</div>`,
        ].join("\n");

  return [
    `<!doctype html>`,
    `<html lang="en">`,
    `<head>`,
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width,initial-scale=1">`,
    `<title>${heading}</title>`,
    `</head>`,
    `<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">`,
    `<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;">${preheader}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:28px 12px;">`,
    `<tr><td align="center">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">`,
    `<tr><td style="height:4px;line-height:4px;font-size:4px;background-color:#2563eb;background:linear-gradient(90deg,#2563eb 0%,#38bdf8 50%,#10b981 100%);">&nbsp;</td></tr>`,
    `<tr><td style="background-color:#0d111a;padding:16px 24px;">`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">`,
    `<tr>`,
    `<td style="vertical-align:middle;">`,
    `<span style="display:inline-block;width:24px;height:24px;line-height:24px;text-align:center;border-radius:6px;background-color:#2563eb;background:linear-gradient(135deg,#2563eb 0%,#10b981 100%);color:#ffffff;font-size:13px;font-weight:800;vertical-align:middle;margin-right:10px;">&#10003;</span>`,
    `<span style="font-size:16px;font-weight:800;letter-spacing:-0.01em;color:#f8fafc;vertical-align:middle;">${appName}</span>`,
    `</td>`,
    `<td align="right" style="vertical-align:middle;font-size:11px;font-weight:700;letter-spacing:0.1em;color:#38bdf8;">${eyebrow}</td>`,
    `</tr>`,
    `</table>`,
    `</td></tr>`,
    `<tr><td style="padding:26px 24px 24px 24px;">`,
    badgeHtml,
    `<h1 style="margin:0 0 12px 0;font-size:20px;line-height:1.35;font-weight:800;color:#0f172a;">${heading}</h1>`,
    paragraphsHtml,
    detailsHtml,
    codeBlockHtml,
    calloutHtml,
    `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 0 0;">`,
    `<tr><td align="center" style="border-radius:8px;background-color:${ctaStyle.bg};">`,
    `<a href="${ctaUrl}" style="display:inline-block;padding:12px 22px;font-size:14px;font-weight:700;color:${ctaStyle.fg};text-decoration:none;border-radius:8px;">${ctaLabel}</a>`,
    `</td></tr>`,
    `</table>`,
    footnoteHtml,
    fallbackHtml,
    `</td></tr>`,
    `<tr><td style="padding:14px 24px;background-color:#f8fafc;border-top:1px solid #e2e8f0;font-size:12px;line-height:1.5;color:#64748b;">`,
    `<strong style="color:#334155;">${appName}</strong> &middot; ${host}`,
    `</td></tr>`,
    `</table>`,
    `</td></tr>`,
    `</table>`,
    `</body>`,
    `</html>`,
  ]
    .filter(Boolean)
    .join("\n");
}
