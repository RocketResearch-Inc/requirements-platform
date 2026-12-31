import { NextResponse, type NextRequest } from "next/server";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { getConfig } from "@/lib/config";
import { validateSameOriginMutation } from "@/lib/csrf-origin";
import { withAlternatives } from "@/lib/project-alternatives-repo";
import {
  createProjectAlternative,
  listProjectAlternatives,
} from "@/lib/project-alternatives-service";
import { readBoundedJsonBody } from "@/lib/request-body";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";

export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
  Vary: "Cookie",
};

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const { slug } = await context.params;
  const inviteToken = request.nextUrl.searchParams.get("invite") ?? undefined;
  const config = getConfig();
  const user = await getCurrentEntitlementUser().catch(() => null);
  const outcome = await withAlternatives(slug, false, (project, repo) => listProjectAlternatives({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    config,
    inviteToken,
    repo,
  }));

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }
  return NextResponse.json(
    { alternatives: outcome.alternatives },
    { status: 200, headers: NO_STORE_HEADERS },
  );
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ slug: string }> },
) {
  const originCheck = validateSameOriginMutation(request);
  if (!originCheck.allowed) {
    return NextResponse.json(
      { error: originCheck.reason },
      { status: 403, headers: NO_STORE_HEADERS },
    );
  }

  const config = getConfig();
  if (config.allowReadOnlyPreview) {
    return NextResponse.json(
      { error: "Adding alternatives is disabled in read-only preview mode." },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in to add an existing solution candidate." },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const limited = await enforceWriteRateLimit({
    bucket: "project-alternative",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 32 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.error },
      { status: parsed.status, headers: NO_STORE_HEADERS },
    );
  }

  const { slug } = await context.params;
  const inviteToken = request.nextUrl.searchParams.get("invite") ?? undefined;
  const outcome = await withAlternatives(slug, true, (project, repo) => createProjectAlternative({
    user,
    project: project
      ? { ...project, acceptedSolutionAuthorId: project.acceptedSolution?.authorId ?? null }
      : null,
    requirementIds: project?.requirements.map(r => r.id),
    requirementCount: project?.requirements.length ?? 0,
    config,
    inviteToken,
    rawBody: parsed.value,
    repo,
  }));

  if (!outcome.ok) {
    return NextResponse.json(
      { error: outcome.error },
      { status: outcome.statusCode, headers: NO_STORE_HEADERS },
    );
  }

  return NextResponse.json(
    { alternative: outcome.alternative },
    { status: 201, headers: NO_STORE_HEADERS },
  );
}
