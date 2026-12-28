import { NextResponse } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { buildNotificationFeed } from "@/lib/notifications-service";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

export async function GET() {
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const now = new Date();
  // Match canAccessProject: an email-bound invitation must also match any
  // bound user ID. Restricted deployments never accept ID-only grants.
  const recipient = [
    ...(user.emailVerified && user.email.trim() ? [{
      email: { equals: user.email.trim().toLowerCase(), mode: "insensitive" as const },
      OR: [{ invitedUserId: null }, { invitedUserId: user.id }],
    }] : []),
    ...(getConfig().restrictedBeta ? [] : [{ email: null, invitedUserId: user.id }]),
  ];
  const activeInvite = {
    revokedAt: null,
    AND: [
      { OR: recipient },
      { OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
    ],
  };

  // Run sequentially to avoid bursting 4 parallel connections on every signed-in page load.
  const receivedProposals = await db.solution.findMany({
    where: {
      authorId: { not: user.id },
      status: { not: "WITHDRAWN" },
      project: { authorId: user.id },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      createdAt: true,
      author: { select: { username: true, name: true } },
      project: { select: { slug: true, title: true } },
    },
  });

  const proposalUpdates = await db.solution.findMany({
    where: {
      authorId: user.id,
      status: { in: ["SHORTLISTED", "CHANGES_REQUESTED", "ACCEPTED", "REJECTED"] },
    },
    orderBy: { updatedAt: "desc" },
    take: 10,
    select: {
      id: true,
      status: true,
      updatedAt: true,
      project: { select: { slug: true, title: true } },
    },
  });

  const proposalComments = await db.solutionComment.findMany({
    where: {
      authorId: { not: user.id },
      solution: {
        OR: [{ authorId: user.id }, { project: { authorId: user.id } }],
      },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      solutionId: true,
      body: true,
      createdAt: true,
      author: { select: { username: true, name: true } },
      solution: {
        select: {
          project: { select: { slug: true, title: true } },
        },
      },
    },
  });

  const projectComments = await db.projectComment.findMany({
    where: {
      hiddenAt: null,
      authorId: { not: user.id },
      project: {
        OR: [
          { authorId: user.id },
          {
            AND: [
              { projectComments: { some: { authorId: user.id, hiddenAt: null } } },
              {
                OR: [
                  { visibility: "PUBLIC", status: { not: "DRAFT" } },
                  { visibility: "PRIVATE", acceptedSolution: { authorId: user.id } },
                  { visibility: "PRIVATE", invites: { some: activeInvite } },
                ],
              },
            ],
          },
        ],
      },
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      body: true,
      createdAt: true,
      author: { select: { username: true, name: true } },
      project: { select: { slug: true, title: true } },
    },
  });

  const privateInvites = await db.projectInvite.findMany({
    where: {
      createdById: { not: user.id },
      project: { visibility: "PRIVATE", authorId: { not: user.id } },
      ...activeInvite,
    },
    orderBy: { createdAt: "desc" },
    take: 10,
    select: {
      id: true,
      createdAt: true,
      createdBy: { select: { username: true, name: true } },
      project: { select: { slug: true, title: true } },
    },
  });

  const notifications = buildNotificationFeed({
    receivedProposals: receivedProposals.map((p) => ({
      id: p.id,
      projectSlug: p.project.slug,
      projectTitle: p.project.title,
      authorLabel: p.author.username ?? p.author.name ?? "member",
      createdAt: p.createdAt,
    })),
    proposalUpdates: proposalUpdates.map((u) => ({
      id: u.id,
      status: u.status,
      projectSlug: u.project.slug,
      projectTitle: u.project.title,
      updatedAt: u.updatedAt,
    })),
    proposalComments: proposalComments.map((c) => ({
      id: c.id,
      solutionId: c.solutionId,
      projectSlug: c.solution.project.slug,
      projectTitle: c.solution.project.title,
      authorLabel: c.author.username ?? c.author.name ?? "member",
      body: c.body,
      createdAt: c.createdAt,
    })),
    projectComments: projectComments.map((c) => ({
      id: c.id,
      projectSlug: c.project.slug,
      projectTitle: c.project.title,
      authorLabel: c.author.username ?? c.author.name ?? "member",
      body: c.body,
      createdAt: c.createdAt,
    })),
    privateInvites: privateInvites.map((inv) => ({
      id: inv.id,
      projectSlug: inv.project.slug,
      projectTitle: inv.project.title,
      inviterLabel: inv.createdBy.username ?? inv.createdBy.name ?? "member",
      createdAt: inv.createdAt,
    })),
    limit: 20,
  });

  return NextResponse.json({ notifications }, { headers: NO_STORE_HEADERS });
}
