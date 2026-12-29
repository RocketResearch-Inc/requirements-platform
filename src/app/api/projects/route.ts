import { NextResponse } from "next/server";
import { enforceWriteRateLimit } from "@/lib/write-rate-limit";
import { getCurrentEntitlementUser } from "@/lib/auth";
import { createBillingProvider } from "@/lib/billing";
import { getConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { canAccessFeed } from "@/lib/entitlements";
import { createProjectWithRequirements, type ProjectCreateRepository } from "@/lib/projects-service";
import { readBoundedJsonBody } from "@/lib/request-body";
import { rankPublicFeed } from "@/lib/ranking";
import { parseFeedQuery } from "@/lib/feed-query";
import { DEFAULT_FEED_PAGE_SIZE, paginateFeedItems, publicFeedWhere, selectFeedIds } from "@/lib/feed-selection";
import { displayAuthorSelect, publicAuthor } from "@/lib/member-display";

const prismaProjectRepo: ProjectCreateRepository = {
  async createProject(data) {
    return db.project.create({
      data: {
        slug: data.slug,
        authorId: data.authorId,
        title: data.title,
        description: data.description,
        deliverable: data.deliverable,
        ...(data.acceptanceChecks !== undefined ? { acceptanceChecks: data.acceptanceChecks } : {}),
        tags: data.tags,
        visibility: data.visibility,
        status: data.status,
        requirements: {
          create: data.requirements.map((req, index) => ({
            order: index,
            title: req.title,
            details: req.details,
            priority: req.priority,
          })),
        },
      },
      include: {
        requirements: { orderBy: { order: "asc" } },
      },
    });
  },
  async updateProjectStatus(projectId, status) {
    return db.project.update({
      where: { id: projectId },
      data: { status },
      include: {
        requirements: { orderBy: { order: "asc" } },
      },
    });
  },
  async deleteProject(projectId) {
    await db.project.delete({ where: { id: projectId } });
  },
  async createBounty(data) {
    return db.bounty.create({ data });
  },
};

export async function GET(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();

  if (!canAccessFeed(user, config)) {
    return NextResponse.json(
      { error: "Sign in to access the feed." },
      {
        status: 401,
        headers: {
          "Cache-Control": "private, no-store, max-age=0",
          Vary: "Cookie",
        },
      },
    );
  }

  const { searchParams } = new URL(request.url);
  const search = parseFeedQuery(searchParams);
  const { sort, page } = search;
  const rawLimit = Number(searchParams.get("limit") ?? DEFAULT_FEED_PAGE_SIZE);
  const pageSize = Number.isInteger(rawLimit) && rawLimit >= 1 && rawLimit <= 50 ? rawLimit : DEFAULT_FEED_PAGE_SIZE;
  const now = new Date();
  const allRankedIds = await selectFeedIds(search, now, (args) => db.project.findMany(args));
  const { items: pageIds, pagination } = paginateFeedItems(allRankedIds, page, pageSize);
  const projects = pageIds.length
    ? await db.project.findMany({
        where: { ...publicFeedWhere, id: { in: pageIds } },
        orderBy: { id: "asc" },
        include: {
          author: { select: displayAuthorSelect },
          requirements: {
            orderBy: { order: "asc" },
          },
          bounty: {
            select: { amountCents: true, currency: true, status: true, provider: true },
          },
          votes: user
            ? {
                where: { userId: user.id },
                select: { userId: true },
              }
            : false,
          _count: {
            select: { solutions: true },
          },
        },
      })
    : [];

  const ranked = rankPublicFeed(
    projects.map(({ votes, featuredUntil: _placement, author, ...p }) => ({
      ...p,
      author: publicAuthor(author, now),
      bountyAmountCents: p.bounty?.amountCents ?? 0,
      bountyStatus: p.bounty?.status ?? null,
      viewerHasVoted: Array.isArray(votes) && votes.length > 0,
    })),
    sort,
    now,
    search,
  );

  return NextResponse.json({ sort, projects: ranked, pagination }, {
    headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" },
  });
}

export async function POST(request: Request) {
  const config = getConfig();
  const user = await getCurrentEntitlementUser();
  if (!user) {
    return NextResponse.json(
      { error: "Sign in with an account to publish requirements." },
      { status: 401, headers: { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie" } },
    );
  }
  const limited = await enforceWriteRateLimit({
    bucket: "project-create",
    request,
    userId: user.id,
    trustedProxyMode: config.trustedProxyMode,
  });
  if (limited) return limited;

  const parsed = await readBoundedJsonBody(request, { maxBytes: 128 * 1024 });
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  }
  const body = parsed.value;

  const billing = createBillingProvider(config);
  const outcome = await createProjectWithRequirements({
    user,
    rawBody: body,
    config,
    billing,
    repo: prismaProjectRepo,
  });

  if (!outcome.ok) {
    return NextResponse.json(
      outcome.errors ? { errors: outcome.errors } : { error: outcome.error },
      { status: outcome.statusCode },
    );
  }

  return NextResponse.json(
    {
      project: outcome.project,
      ...(outcome.bounty ? { bounty: outcome.bounty } : {}),
      ...(outcome.checkoutUrl !== undefined ? { checkoutUrl: outcome.checkoutUrl } : {}),
    },
    { status: outcome.statusCode },
  );
}
