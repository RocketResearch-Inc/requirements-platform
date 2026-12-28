/**
 * Pure notification feed assembly derived from existing database records
 * (proposals received, proposal status/comment updates, private project invites).
 * Requires zero additional database tables or migrations.
 */

import { buildProposalDeepLink } from "./account-summary.ts";

export type NotificationKind =
  | "PROPOSAL_RECEIVED"
  | "PROPOSAL_UPDATE"
  | "PROPOSAL_COMMENT"
  | "PROJECT_COMMENT"
  | "PRIVATE_INVITE";

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  title: string;
  detail: string;
  href: string;
  createdAt: string;
}

export interface NotificationFeedInput {
  receivedProposals: Array<{
    id: string;
    projectSlug: string;
    projectTitle: string;
    authorLabel: string;
    createdAt: Date;
  }>;
  proposalUpdates: Array<{
    id: string;
    status: string;
    projectSlug: string;
    projectTitle: string;
    updatedAt: Date;
  }>;
  proposalComments: Array<{
    id: string;
    solutionId: string;
    projectSlug: string;
    projectTitle: string;
    authorLabel: string;
    body: string;
    createdAt: Date;
  }>;
  projectComments?: Array<{
    id: string;
    projectSlug: string;
    projectTitle: string;
    authorLabel: string;
    body: string;
    createdAt: Date;
  }>;
  privateInvites: Array<{
    id: string;
    projectSlug: string;
    projectTitle: string;
    inviterLabel: string;
    createdAt: Date;
  }>;
  limit?: number;
}

const STATUS_LABELS: Record<string, string> = {
  SHORTLISTED: "was shortlisted",
  CHANGES_REQUESTED: "has changes requested",
  ACCEPTED: "was accepted",
  REJECTED: "was not selected",
};

export function buildNotificationFeed(input: NotificationFeedInput): NotificationItem[] {
  const items: NotificationItem[] = [];

  for (const prop of input.receivedProposals) {
    items.push({
      id: `prop-${prop.id}`,
      kind: "PROPOSAL_RECEIVED",
      title: `New proposal on "${prop.projectTitle}"`,
      detail: `@${prop.authorLabel} submitted a proposed solution.`,
      href: buildProposalDeepLink(prop.projectSlug, prop.id),
      createdAt: prop.createdAt.toISOString(),
    });
  }

  for (const upd of input.proposalUpdates) {
    const verb = STATUS_LABELS[upd.status] ?? `status changed to ${upd.status}`;
    items.push({
      id: `status-${upd.id}-${upd.status}`,
      kind: "PROPOSAL_UPDATE",
      title: `Your proposal ${verb}`,
      detail: upd.projectTitle,
      href: buildProposalDeepLink(upd.projectSlug, upd.id),
      createdAt: upd.updatedAt.toISOString(),
    });
  }

  for (const c of input.proposalComments) {
    const snippet = c.body.replace(/\s+/g, " ").trim().slice(0, 90);
    items.push({
      id: `comment-${c.id}`,
      kind: "PROPOSAL_COMMENT",
      title: `Comment from @${c.authorLabel} on "${c.projectTitle}"`,
      detail: snippet.length < c.body.trim().length ? `${snippet}…` : snippet,
      href: `${buildProposalDeepLink(c.projectSlug, c.solutionId)}`,
      createdAt: c.createdAt.toISOString(),
    });
  }

  for (const c of input.projectComments ?? []) {
    const snippet = c.body.replace(/\s+/g, " ").trim().slice(0, 90);
    items.push({
      id: `discussion-${c.id}`,
      kind: "PROJECT_COMMENT",
      title: `Question from @${c.authorLabel} on "${c.projectTitle}"`,
      detail: snippet.length < c.body.trim().length ? `${snippet}…` : snippet,
      href: `/projects/${encodeURIComponent(c.projectSlug)}#discussion-${encodeURIComponent(c.id)}`,
      createdAt: c.createdAt.toISOString(),
    });
  }

  for (const inv of input.privateInvites) {
    items.push({
      id: `invite-${inv.id}`,
      kind: "PRIVATE_INVITE",
      title: `Invited to private project "${inv.projectTitle}"`,
      detail: `@${inv.inviterLabel} invited you to view and propose solutions.`,
      href: `/projects/${encodeURIComponent(inv.projectSlug)}`,
      createdAt: inv.createdAt.toISOString(),
    });
  }

  items.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  return items.slice(0, Math.min(Math.max(input.limit ?? 20, 1), 50));
}
