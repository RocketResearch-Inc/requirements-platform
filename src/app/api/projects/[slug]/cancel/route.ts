import { NextResponse } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canAccessProject, canManageOwnedResource } from "@/lib/entitlements";
import { ConflictError } from "@/lib/errors";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const runtime = "nodejs";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

interface RouteContext {
  params: Promise<{ slug: string }>;
}

export async function POST(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json({ error: "Sign in to cancel this project." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const limited = await enforceWriteRateLimit({
    bucket: "project-edit",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const existing = await db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      authorId: true,
      visibility: true,
      status: true,
      bounty: { select: { status: true } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
    },
  });

  if (!existing) {
    return NextResponse.json({ error: "Project not found." }, { status: 404, headers: NO_STORE_HEADERS });
  }

  if (!canManageOwnedResource(user, existing.authorId, config)) {
    if (
      existing.visibility === "PRIVATE" &&
      !canAccessProject(user, existing, config, { invites: existing.invites })
    ) {
      return NextResponse.json({ error: "Project not found." }, { status: 404, headers: NO_STORE_HEADERS });
    }
    return NextResponse.json(
      { error: "Only the project author can cancel this project." },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  if (existing.status === "ACCEPTED" || existing.status === "CANCELLED") {
    return NextResponse.json(
      { error: `Cannot cancel a project once it is ${existing.status}.` },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }

  if (existing.bounty?.status === "FUNDED") {
    return NextResponse.json(
      { error: "Projects with a funded reward cannot be cancelled directly." },
      { status: 409, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const cancelled = await db.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${existing.id} FOR NO KEY UPDATE`;
      const current = await tx.project.findUnique({
        where: { id: existing.id },
        select: { status: true, bounty: { select: { status: true } } },
      });
      if (!current || current.status === "ACCEPTED" || current.status === "CANCELLED") {
        throw new ConflictError("Project can no longer be cancelled because its status changed.");
      }
      if (current.bounty?.status === "FUNDED") {
        throw new ConflictError("Projects with a funded reward cannot be cancelled directly.");
      }
      return tx.project.update({
        where: { id: existing.id },
        data: { status: "CANCELLED", featuredUntil: null },
        select: { id: true, slug: true, status: true },
      });
    }, { isolationLevel: "ReadCommitted" });

    return NextResponse.json({ project: cancelled }, { status: 200, headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof ConflictError) {
      return NextResponse.json({ error: err.message }, { status: 409, headers: NO_STORE_HEADERS });
    }
    throw err;
  }
}
