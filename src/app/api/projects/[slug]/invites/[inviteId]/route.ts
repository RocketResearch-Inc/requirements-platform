import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { revokeProjectInvite, type ProjectInviteRepository } from "@/lib/invites-service";

const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" };

interface RouteContext {
  params: Promise<{ slug: string; inviteId: string }>;
}

const prismaInviteRepo: ProjectInviteRepository = {
  async findUserIdByEmail() {
    return null;
  },
  async listInvites() {
    return [];
  },
  async createInvite() {
    throw new Error("Unused");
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

export async function DELETE(request: Request, context: RouteContext) {
  const { slug, inviteId } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) return NextResponse.json({ error: "Sign in required." }, { status: 401, headers });
  if (user) {
    const limited = await enforceWriteRateLimit({
      bucket: "invite-revoke",
      request,
      userId: user.id,
      trustedProxyMode: config.trustedProxyMode,
    });
    if (limited) return limited;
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

  const outcome = await revokeProjectInvite({
    user,
    project,
    inviteId,
    repo: prismaInviteRepo,
    config,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode, headers });
  }

  return NextResponse.json({ invite: config.restrictedBeta ? { ...outcome.invite, token: undefined, invitedUserId: undefined } : outcome.invite }, { headers });
}
