import { NextResponse } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canBrowsePublic } from "@/lib/entitlements";
import { resolveProjectDetailAccess } from "@/lib/projects-service";
import { buildPortableSpecDocument } from "@/lib/spec-markdown";

export const runtime = "nodejs";

interface RouteContext {
  params: Promise<{ slug: string }>;
}

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  Vary: "Cookie",
} as const;

/**
 * Portable, machine-readable JSON representation of a project specification
 * (`schemaVersion: "getreqs.spec.v1"`) with deterministic `REQ-1`, `REQ-2`, ...
 * keys for AI coding agents, Intention Ally, and CI alignment checks.
 *
 * Strictly enforces `canBrowsePublic` and `resolveProjectDetailAccess` (404 on
 * inaccessible private specs) and omits URLs for PRIVATE projects.
 */
export async function GET(request: Request, context: RouteContext) {
  const { slug } = await context.params;
  const { searchParams } = new URL(request.url);
  const inviteToken = searchParams.get("invite") ?? undefined;
  const download = searchParams.get("download") === "1";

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
        select: { id: true, order: true, title: true, details: true, priority: true },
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

  const record = outcome.project;
  const origin = config.appUrl.replace(/\/+$/, "");
  const spec = buildPortableSpecDocument({
    appName: config.appName,
    slug: record.slug,
    title: record.title,
    description: record.description,
    deliverable: record.deliverable,
    acceptanceChecks: project!.acceptanceChecks,
    status: record.status,
    visibility: record.visibility,
    tags: record.tags,
    requirements: project!.requirements,
    projectUrl:
      record.visibility === "PUBLIC"
        ? `${origin}/projects/${encodeURIComponent(record.slug)}`
        : null,
  });

  const safeFilename = record.slug.replace(/[^a-z0-9-]/gi, "-").slice(0, 80) || "spec";
  const headers: Record<string, string> = {
    ...NO_STORE_HEADERS,
    ...(download ? { "Content-Disposition": `attachment; filename="${safeFilename}.spec.json"` } : {}),
  };

  return NextResponse.json(spec, { status: 200, headers });
}
