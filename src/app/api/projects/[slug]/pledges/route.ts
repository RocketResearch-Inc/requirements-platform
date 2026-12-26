import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import {
  createServicePledge,
  listProjectServicePledges,
  type ServicePledgeRepository,
} from "@/lib/service-pledges-service";
import { readBoundedJsonBody } from "@/lib/request-body";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

const prismaPledgeRepo: Pick<ServicePledgeRepository, "listByProject" | "createPledge"> = {
  async listByProject(projectId) {
    return db.servicePledge.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
    });
  },
  async createPledge(data) {
    return db.servicePledge.create({ data });
  },
};

async function loadPledgeProject(slug: string) {
  const project = await db.project.findUnique({
    where: { slug },
    include: {
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
      acceptedSolution: { select: { authorId: true } },
    },
  });
  if (!project) return null;
  return {
    id: project.id,
    authorId: project.authorId,
    visibility: project.visibility,
    status: project.status,
    acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null,
    invites: project.invites,
  };
}

export async function GET(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const inviteToken = new URL(request.url).searchParams.get("invite");
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  const project = await loadPledgeProject(slug);

  const outcome = await listProjectServicePledges({
    user,
    project,
    config,
    repo: prismaPledgeRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json({ pledges: outcome.pledges }, { headers: NO_STORE_HEADERS });
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const inviteToken = new URL(request.url).searchParams.get("invite");
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to post a service pledge." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "pledge-create",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 32 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status, headers: NO_STORE_HEADERS });
  }
  const body = parsed.value;

  const project = await loadPledgeProject(slug);
  const outcome = await createServicePledge({
    user,
    project,
    rawBody: body,
    config,
    repo: prismaPledgeRepo,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }
  return NextResponse.json({ pledge: outcome.pledge }, { status: 201 });
}
