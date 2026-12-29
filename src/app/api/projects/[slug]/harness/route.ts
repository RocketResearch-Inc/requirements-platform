import { NextResponse } from "next/server";
import { generateAcceptanceRunnerScript } from "@/lib/acceptance-harness";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import { resolveProjectDetailAccess } from "@/lib/projects-service";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

/**
 * Generates a downloadable, zero-dependency local/CI Node.js acceptance
 * verification runner (`verify-<slug>.mjs`) for any accessible project spec.
 * Defaults to `--dry-run` so builders inspect commands before running `--run`.
 */
export async function GET(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite") ?? undefined;

  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  if (!canBrowsePublic(user, config)) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: NO_STORE_HEADERS });
  }

  const project = await db.project.findUnique({
    where: { slug },
    select: {
      id: true,
      slug: true,
      authorId: true,
      title: true,
      description: true,
      deliverable: true,
      acceptanceChecks: true,
      tags: true,
      visibility: true,
      status: true,
      voteCount: true,
      requirements: {
        orderBy: { order: "asc" },
        select: { order: true, title: true, priority: true },
      },
      acceptedSolution: { select: { authorId: true } },
      invites: {
        select: { invitedUserId: true, email: true, token: true, expiresAt: true, revokedAt: true },
      },
    },
  });

  const outcome = resolveProjectDetailAccess({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    config,
    inviteToken,
  });

  if (!outcome.ok) {
    return NextResponse.json({ error: "Project not found." }, { status: 404, headers: NO_STORE_HEADERS });
  }

  const script = generateAcceptanceRunnerScript({
    appName: config.appName,
    slug: outcome.project.slug,
    title: outcome.project.title,
    requirements: project!.requirements,
    acceptanceChecks: project!.acceptanceChecks,
  });

  const safeSlug = outcome.project.slug.replace(/[^a-z0-9-]/gi, "-").slice(0, 72) || "spec";
  return new NextResponse(script, {
    status: 200,
    headers: {
      ...NO_STORE_HEADERS,
      "Content-Type": "text/javascript; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Content-Disposition": `attachment; filename="verify-${safeSlug}.mjs"`,
    },
  });
}
