import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getConfig } from "@/lib/config";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { isEmailAllowedForInstance } from "@/lib/entitlements";
import { readInvitationBody } from "@/lib/invitation-proof";
import { issueInvitation, listOwnedShares } from "@/lib/pending-invitations";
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
    const user = await db.user.findUnique({ where: { email }, select: { id: true } });
    return user?.id ?? null;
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
  if (config.selfEnrollBeta) {
    try {
      const result = await listOwnedShares(user, slug);
      return result ? NextResponse.json(result, { headers }) : new Response(null, { status: 404, headers });
    } catch {
      return new Response(null, { status: 503, headers });
    }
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

  const outcome = await listProjectInvites({ user, project, repo: prismaInviteRepo, config });
  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers });
  }

  const invites = config.restrictedBeta
    ? outcome.invites.map(({ token: _token, invitedUserId, ...invite }) => ({
        ...invite, unavailableInBeta: !invite.email || !isEmailAllowedForInstance(invite.email, config) || (config.selfEnrollBeta && !invitedUserId),
      }))
    : outcome.invites;
  return NextResponse.json({ invites }, { headers });
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers });
  if (user) {
    const limited = await enforceWriteRateLimit({
      bucket: "invite-create",
      request,
      userId: user.id,
      trustedProxyMode: config.trustedProxyMode,
    });
    if (limited) return limited;
  }

  if (config.selfEnrollBeta) {
    if (request.headers.get("origin") !== new URL(config.appUrl).origin) {
      return new Response(null, { status: 403, headers });
    }
    const input = await readInvitationBody(request);
    if (!input) return NextResponse.json({ error: "An invitation form is required." }, { status: 400, headers });
    try {
      const owned = await db.project.findFirst({ where: { slug, authorId: user.id, visibility: "PRIVATE" },
        select: { id: true } });
      if (!owned) return new Response(null, { status: 404, headers });
      const pending = await issueInvitation(user, owned.id, input);
      if (!pending) return NextResponse.json({ error: "Check the recipient, duration and form version." },
        { status: 400, headers });
      return NextResponse.json({ pending }, { status: 201, headers });
    } catch {
      return NextResponse.json({ error: "Unable to issue a code. Refresh before retrying." }, { status: 503, headers });
    }
  }

  let body: unknown = {};
  try {
    const text = await request.text();
    body = text ? JSON.parse(text) : {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400, headers });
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
    rawBody: body,
    repo: prismaInviteRepo,
    config,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode, headers },
    );
  }

  return NextResponse.json(
    { invite: config.restrictedBeta ? { ...outcome.invite, token: undefined, invitedUserId: undefined } : outcome.invite, sharePath: outcome.sharePath },
    { status: outcome.statusCode, headers },
  );
}
