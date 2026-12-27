/**
 * Privacy-preserving, best-effort activity email notifications reusing the
 * configured transactional mailer (`src/lib/mailer.ts`).
 *
 * Security & privacy invariants:
 * - Strictly opt-in via `ACTIVITY_EMAIL_NOTIFICATIONS_ENABLED=true` (disabled by default
 *   so tests, synthetic runs, and deployments without explicit opt-in send zero emails).
 * - Never leaks private project titles, descriptions, slugs, summaries, comments, or
 *   invite tokens in emails: private-project notifications only direct the recipient to
 *   sign in on `/account`.
 * - Always best-effort: caller catches/ignores delivery errors so SMTP hiccups never
 *   fail or roll back API mutations.
 */

import { renderBrandedEmailHtml } from "./email-template.ts";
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
      solutionSummary?: string;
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
      evaluationComment?: string;
    }
  | {
      kind: "PRIVATE_INVITE";
      recipientEmail: string;
      appName: string;
      appUrl: string;
      inviterLabel: string;
    };

function cleanSingleLine(text: string, maxLen = 120): string {
  return text.replace(/[\r\n\0]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

function cleanSnippet(text: string | undefined, maxLen = 220): string | null {
  if (!text) return null;
  const cleaned = text.replace(/[\r\n\0]+/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1).trimEnd()}…`;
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
    const html = renderBrandedEmailHtml({
      appName,
      appUrl: baseUrl,
      eyebrow: "Invitation",
      preheader: `${inviter} invited you to collaborate on a private project on ${appName}.`,
      badge: { text: "Private Project Invite", tone: "violet" },
      heading: "You've been invited to a private project",
      paragraphs: [
        `${inviter} invited you to review a private requirements spec and propose solutions on ${appName}.`,
      ],
      details: [{ label: "Invited by", value: inviter }],
      callout: {
        tone: "privacy",
        label: "Private by design",
        text: "Project titles, requirements, and invite links are kept out of emails. Sign in on your account page to open this project.",
      },
      cta: { label: "Open My Account", url: accountUrl, tone: "primary" },
    });
    return { to: event.recipientEmail, subject, text, html };
  }

  const isPublic = event.projectVisibility === "PUBLIC";
  const publicTitle = isPublic ? cleanSingleLine(event.projectTitle, 100) : "your private project";
  const targetUrl = isPublic
    ? `${baseUrl}/projects/${encodeURIComponent(event.projectSlug)}`
    : accountUrl;

  if (event.kind === "SOLUTION_SUBMITTED") {
    const actor = cleanSingleLine(event.actorLabel, 60);
    const publicSummary = isPublic ? cleanSnippet(event.solutionSummary, 220) : null;
    const subject = isPublic
      ? `New proposed solution on "${publicTitle}" — ${appName}`
      : `New proposed solution on your private project — ${appName}`;
    const text =
      `${actor} submitted a proposed solution on ${isPublic ? `"${publicTitle}"` : "your private project"} on ${appName}.\n\n` +
      (publicSummary ? `Summary: ${publicSummary}\n\n` : "") +
      `Review it here:\n${targetUrl}`;
    const html = renderBrandedEmailHtml({
      appName,
      appUrl: baseUrl,
      eyebrow: "Activity",
      preheader: isPublic
        ? `${actor} submitted a solution for "${publicTitle}".`
        : `${actor} submitted a solution on your private project.`,
      badge: { text: "New Proposal", tone: "blue" },
      heading: "A new solution is ready for review",
      paragraphs: [
        isPublic
          ? `${actor} proposed a solution on your public spec. Check requirement coverage, review deliverables, and decide whether to shortlist, request changes, or accept.`
          : `${actor} proposed a solution on one of your private projects. Sign in to review requirement coverage and deliverables.`,
      ],
      details: isPublic
        ? [
            { label: "Project", value: publicTitle },
            { label: "Submitted by", value: actor },
          ]
        : [{ label: "Submitted by", value: actor }],
      callout: isPublic
        ? publicSummary
          ? { tone: "quote", label: "Proposal summary", text: publicSummary }
          : undefined
        : {
            tone: "privacy",
            label: "Private project",
            text: "For your privacy, private project titles, links, and proposal text are never included in email notifications.",
          },
      cta: {
        label: isPublic ? "Review Proposed Solution" : "Review on Account Page",
        url: targetUrl,
        tone: "primary",
      },
    });
    return { to: event.recipientEmail, subject, text, html };
  }

  const publicComment = isPublic ? cleanSnippet(event.evaluationComment, 220) : null;
  const statusMeta =
    event.nextStatus === "ACCEPTED"
      ? {
          statusLabel: "accepted",
          badgeText: "Solution Accepted",
          badgeTone: "emerald" as const,
          heading: "Your solution was accepted!",
          leadPublic:
            "Great work — the project owner accepted your proposed solution. It is now featured as the accepted solution on the project page.",
          leadPrivate:
            "Great work — the project owner accepted your proposed solution on a private project.",
          ctaLabel: isPublic ? "View Accepted Solution" : "View on Account Page",
          ctaTone: "emerald" as const,
          footnote: isPublic
            ? "Tip: You can pin this accepted solution to your public portfolio from your Account page."
            : undefined,
        }
      : event.nextStatus === "SHORTLISTED"
        ? {
            statusLabel: "shortlisted",
            badgeText: "Shortlisted",
            badgeTone: "sky" as const,
            heading: "Your solution made the shortlist",
            leadPublic:
              "The project owner shortlisted your proposed solution and is reviewing it closely.",
            leadPrivate:
              "The project owner shortlisted your proposed solution on a private project.",
            ctaLabel: isPublic ? "View Project Status" : "View on Account Page",
            ctaTone: "primary" as const,
            footnote: undefined,
          }
        : {
            statusLabel: "marked as changes requested",
            badgeText: "Changes Requested",
            badgeTone: "amber" as const,
            heading: "The requester asked for a few updates",
            leadPublic:
              "The project owner reviewed your proposed solution and requested changes. Open the project to read their notes and revise your proposal.",
            leadPrivate:
              "The project owner reviewed your proposed solution on a private project and requested changes. Sign in to view their notes and revise your proposal.",
            ctaLabel: isPublic ? "Review Feedback & Update" : "View on Account Page",
            ctaTone: "primary" as const,
            footnote: undefined,
          };

  const subject = isPublic
    ? `Your solution on "${publicTitle}" was ${statusMeta.statusLabel} — ${appName}`
    : `Update on your proposed solution — ${appName}`;
  const text =
    `Your proposed solution on ${isPublic ? `"${publicTitle}"` : "a private project"} was ${statusMeta.statusLabel} on ${appName}.\n\n` +
    (publicComment ? `Reviewer note: ${publicComment}\n\n` : "") +
    `View details:\n${targetUrl}`;
  const html = renderBrandedEmailHtml({
    appName,
    appUrl: baseUrl,
    eyebrow: "Evaluation",
    preheader: isPublic
      ? `Your solution on "${publicTitle}" was ${statusMeta.statusLabel}.`
      : `Your proposed solution was ${statusMeta.statusLabel} on ${appName}.`,
    badge: { text: statusMeta.badgeText, tone: statusMeta.badgeTone },
    heading: statusMeta.heading,
    paragraphs: [isPublic ? statusMeta.leadPublic : statusMeta.leadPrivate],
    details: isPublic
      ? [
          { label: "Project", value: publicTitle },
          { label: "Status", value: statusMeta.badgeText },
        ]
      : [{ label: "Status", value: statusMeta.badgeText }],
    callout: isPublic
      ? publicComment
        ? { tone: "quote", label: "Reviewer note", text: publicComment }
        : undefined
      : {
          tone: "privacy",
          label: "Private project",
          text: "For your privacy, private project titles, links, and evaluation notes are never included in email notifications.",
        },
    cta: { label: statusMeta.ctaLabel, url: targetUrl, tone: statusMeta.ctaTone },
    footnote: statusMeta.footnote,
  });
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
