import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import {
  transitionServicePledge,
  type ServicePledgeRepository,
} from "@/lib/service-pledges-service";

interface RouteContext {
  params: Promise<{ slug: string; pledgeId: string }>;
}

const prismaPledgeUpdateRepo: Pick<ServicePledgeRepository, "findById" | "updatePledgeStatus"> = {
  async findById(pledgeId) {
    return db.servicePledge.findUnique({ where: { id: pledgeId } });
  },
  async updatePledgeStatus(pledgeId, data) {
    return db.servicePledge.update({
      where: { id: pledgeId },
      data,
    });
  },
};

export async function PATCH(request: Request, context: RouteContext) {
  const { slug, pledgeId } = await context.params;
  const inviteToken = new URL(request.url).searchParams.get("invite");
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (user) {
    const limited = await enforceWriteRateLimit({
      bucket: "pledge-transition",
      request,
      userId: user.id,
      trustedProxyMode: config.trustedProxyMode,
    });
    if (limited) return limited;
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const rawAction =
    body && typeof body === "object" && typeof (body as Record<string, unknown>).action === "string"
      ? (body as Record<string, unknown>).action
      : null;

  if (rawAction !== "MARK_DELEGATED" && rawAction !== "WITHDRAW") {
    return NextResponse.json(
      { error: 'Action must be "MARK_DELEGATED" or "WITHDRAW".' },
      { status: 400 },
    );
  }

  const project = await db.project.findUnique({
    where: { slug },
    include: {
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
    },
  });

  const outcome = await transitionServicePledge({
    user,
    project: project
      ? {
          id: project.id,
          authorId: project.authorId,
          visibility: project.visibility,
          status: project.status,
          acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
          invites: project.invites,
        }
      : null,
    pledgeId,
    action: rawAction,
    config,
    repo: prismaPledgeUpdateRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: outcome.error }, { status: outcome.statusCode });
  }
  return NextResponse.json({ pledge: outcome.pledge });
}
