/**
 * Privacy-preserving, best-effort activity email notifications reusing the
 * configured transactional mailer (`src/lib/mailer.ts`).
 *
 * Security & privacy invariants:
 * - Strictly opt-in via `ACTIVITY_EMAIL_NOTIFICATIONS_ENABLED=true` (disabled by default
 *   so tests, synthetic runs, and deployments without explicit opt-in send zero emails).
 * - Never leaks private project titles, descriptions, slugs, or invite tokens in emails:
 *   private-project notifications only direct the recipient to sign in on `/account`.
 * - Always best-effort: caller catches/ignores delivery errors so SMTP hiccups never
 *   fail or roll back API mutations.
 */

import { createConfiguredMailer, type TransactionalMailer } from "./mailer.ts";

export type ActivityNotificationEvent =
  | {
      kind: "SOLUTION_SUBMITTED";
      recipientEmail: string;
      appName: string;
      appUrl: string;
      projectVisibility: "PUBLIC" | "PRIVATE";
      projectTitle: string;
      projectSlug: string;
      actorLabel: string;
    }
  | {
      kind: "SOLUTION_EVALUATED";
      recipientEmail: string;
      appName: string;
      appUrl: string;
      projectVisibility: "PUBLIC" | "PRIVATE";
      projectTitle: string;
      projectSlug: string;
      nextStatus: "SHORTLISTED" | "CHANGES_REQUESTED" | "ACCEPTED";
    }
  | {
      kind: "PRIVATE_INVITE";
      recipientEmail: string;
      appName: string;
      appUrl: string;
      inviterLabel: string;
    };

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function cleanSingleLine(text: string, maxLen = 120): string {
  return text.replace(/[\r\n\0]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

export function buildActivityNotificationEmail(event: ActivityNotificationEvent): {
  to: string;
  subject: string;
  text: string;
  html: string;
} {
  const baseUrl = event.appUrl.replace(/\/+$/, "");
  const accountUrl = `${baseUrl}/account`;
  const appName = cleanSingleLine(event.appName, 60);

  if (event.kind === "PRIVATE_INVITE") {
    const inviter = cleanSingleLine(event.inviterLabel, 60);
    const subject = `You were invited to a private project on ${appName}`;
    const text =
      `${inviter} invited you to collaborate on a private requirements spec on ${appName}.\n\n` +
      `Sign in and open your account page to view it:\n${accountUrl}\n\n` +
      `For privacy, private project details are never included in emails.`;
    const html =
      `<p><strong>${escapeHtml(inviter)}</strong> invited you to collaborate on a private requirements spec on ${escapeHtml(appName)}.</p>` +
      `<p><a href="${escapeHtml(accountUrl)}">Sign in to view on your account page</a></p>` +
      `<p style="color:#64748b;font-size:12px">For privacy, private project details are never included in emails.</p>`;
    return { to: event.recipientEmail, subject, text, html };
  }

  const isPublic = event.projectVisibility === "PUBLIC";
  const publicTitle = isPublic ? cleanSingleLine(event.projectTitle, 100) : "your private project";
  const targetUrl = isPublic
    ? `${baseUrl}/projects/${encodeURIComponent(event.projectSlug)}`
    : accountUrl;

  if (event.kind === "SOLUTION_SUBMITTED") {
    const actor = cleanSingleLine(event.actorLabel, 60);
    const subject = isPublic
      ? `New proposed solution on "${publicTitle}" — ${appName}`
      : `New proposed solution on your private project — ${appName}`;
    const text =
      `${actor} submitted a proposed solution on ${isPublic ? `"${publicTitle}"` : "your private project"} on ${appName}.\n\n` +
      `Review it here:\n${targetUrl}`;
    const html =
      `<p><strong>${escapeHtml(actor)}</strong> submitted a proposed solution on ${isPublic ? `<strong>${escapeHtml(publicTitle)}</strong>` : "your private project"} on ${escapeHtml(appName)}.</p>` +
      `<p><a href="${escapeHtml(targetUrl)}">Review the proposed solution</a></p>`;
    return { to: event.recipientEmail, subject, text, html };
  }

  const statusLabel =
    event.nextStatus === "ACCEPTED"
      ? "accepted"
      : event.nextStatus === "SHORTLISTED"
        ? "shortlisted"
        : "marked as changes requested";
  const subject = isPublic
    ? `Your solution on "${publicTitle}" was ${statusLabel} — ${appName}`
    : `Update on your proposed solution — ${appName}`;
  const text =
    `Your proposed solution on ${isPublic ? `"${publicTitle}"` : "a private project"} was ${statusLabel} on ${appName}.\n\n` +
    `View details:\n${targetUrl}`;
  const html =
    `<p>Your proposed solution on ${isPublic ? `<strong>${escapeHtml(publicTitle)}</strong>` : "a private project"} was <strong>${escapeHtml(statusLabel)}</strong> on ${escapeHtml(appName)}.</p>` +
    `<p><a href="${escapeHtml(targetUrl)}">View details</a></p>`;
  return { to: event.recipientEmail, subject, text, html };
}

export async function dispatchActivityNotification(
  event: ActivityNotificationEvent,
  options?: {
    env?: Record<string, string | undefined>;
    mailer?: TransactionalMailer | null;
  },
): Promise<boolean> {
  const env = options?.env ?? process.env;
  if ((env.ACTIVITY_EMAIL_NOTIFICATIONS_ENABLED ?? "").trim().toLowerCase() !== "true") {
    return false;
  }
  const mailer = options?.mailer !== undefined ? options.mailer : createConfiguredMailer(env);
  if (!mailer) return false;
  if (!event.recipientEmail || !event.recipientEmail.includes("@")) return false;

  const message = buildActivityNotificationEmail(event);
  await mailer.send(message);
  return true;
}
