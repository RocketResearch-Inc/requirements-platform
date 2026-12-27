import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getConfig } from "@/lib/config";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { isEmailAllowedForInstance } from "@/lib/entitlements";
import { dispatchActivityNotification } from "@/lib/activity-email-notifications";
import { readBoundedJsonBody } from "@/lib/request-body";
import { db } from "@/lib/db";
import {
  createProjectInvite,
  listProjectInvites,
  type ProjectInviteRepository,
} from "@/lib/invites-service";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const prismaInviteRepo: ProjectInviteRepository = {
  async findUserIdByEmail(email) {
    const user = await db.user.findFirst({
      where: { email: { equals: email, mode: "insensitive" } },
      select: { id: true },
    });
    return user?.id ?? null;
  },
  async findUserByUsername(username) {
    const user = await db.user.findUnique({
      where: { username },
      select: { id: true, email: true },
    });
    return user ? { id: user.id, email: user.email } : null;
  },
  async listInvites(projectId) {
    return db.projectInvite.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
    });
  },
  async createInvite(data) {
    return db.projectInvite.create({ data });
  },
  async findInviteById(inviteId) {
    return db.projectInvite.findUnique({ where: { id: inviteId } });
  },
  async revokeInvite(inviteId, revokedAt) {
    return db.projectInvite.update({
      where: { id: inviteId },
      data: { revokedAt },
    });
  },
};

export async function GET(_request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers });

  const project = await db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      authorId: true,
      visibility: true,
      status: true,
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
    },
  });

  const outcome = await listProjectInvites({ user, project, repo: prismaInviteRepo, config });
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers });
  }

  const invites = config.restrictedBeta
    ? outcome.invites.map(({ token: _token, invitedUserId: _uid, ...invite }) => ({
        ...invite,
        unavailableInBeta: !invite.email || !isEmailAllowedForInstance(invite.email, config),
      }))
    : outcome.invites;
  return NextResponse.json({ invites }, { headers });
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers });

  const limited = await enforceWriteRateLimit({
    bucket: "invite-create",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 16 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status, headers });
  }

  const project = await db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      authorId: true,
      visibility: true,
      status: true,
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
    },
  });

  const outcome = await createProjectInvite({
    user,
    project,
    rawBody: parsed.value,
    repo: prismaInviteRepo,
    config,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode, headers },
    );
  }

  if (outcome.invite.email) {
    void dispatchActivityNotification({
      kind: "PRIVATE_INVITE",
      recipientEmail: outcome.invite.email,
      appName: config.appName,
      appUrl: config.appUrl,
      inviterLabel: user.username ? `@${user.username}` : user.name ?? "A member",
    }).catch(() => undefined);
  }

  return NextResponse.json(
    {
      invite: config.restrictedBeta
        ? { ...outcome.invite, token: undefined, invitedUserId: undefined }
        : outcome.invite,
      sharePath: outcome.sharePath,
    },
    { status: outcome.statusCode, headers },
  );
}
