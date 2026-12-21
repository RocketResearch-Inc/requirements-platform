import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { it } from "node:test";
import { loadConfig, validateRuntimeReadiness } from "../src/lib/config.ts";
import { canAccessProject, type EntitlementUser } from "../src/lib/entitlements.ts";
import { buildFeedHref, buildSavedFilterHref, parseFeedQuery } from "../src/lib/feed-query.ts";
import { selectFeedIds } from "../src/lib/feed-selection.ts";
import { publicAuthor, publicPin, featuredWhere } from "../src/lib/member-display.ts";
import { rankPublicFeed, type RankableProject } from "../src/lib/ranking.ts";
import { sanitizeReturnPath } from "../src/lib/validation.ts";
import { validateSameOriginMutation } from "../src/lib/csrf-origin.ts";
import { createBillingProvider } from "../src/lib/billing/index.ts";

const now = new Date("2031-01-01T00:00:00Z");
const origin = "https://app.example.invalid";
const config = loadConfig({ PLATFORM_MODE: "hosted", APP_URL: origin, BILLING_PROVIDER: "disabled" });
const user: EntitlementUser = {
  id: "viewer", email: "viewer@example.com", emailVerified: now, role: "USER",
  accountTier: "PRO", hasActiveOfficialSubscription: false, hasActiveProSubscription: true,
};
const author = {
  id: "author", name: "Demo", username: null, pinnedSolutionId: "pin-1", showProBadge: false,
  subscriptions: [{ plan: "PRO" as const, status: "ACTIVE" as const, currentPeriodEnd: new Date("2032-01-01") }],
};
const project = {
  id: "match", slug: "sample", visibility: "PUBLIC" as const, status: "OPEN" as const, authorId: author.id,
  title: "Bus & rail", description: "stations", tags: ["transit", "civic"], voteCount: 4,
  createdAt: now, bountyAmountCents: 250, bountyStatus: "FUNDED" as const, bounty: { amountCents: 250, status: "FUNDED" as const },
};

it("round trips all tags and the keyword through account links, both pages, sign-in and feed API", () => {
  const saved = buildSavedFilterHref({ sort: "rewards", query: "Bus & rail", tags: ["transit", "civic"] });
  const view = parseFeedQuery(new URL(saved, origin).searchParams);
  assert.deepEqual(view, { sort: "bounties", query: "Bus & rail", tags: ["transit", "civic"] });
  assert.deepEqual(parseFeedQuery({ q: ["Bus & rail", "other"], tag: ["Transit,civic", "transit"], sort: ["bounties", "top"] }), view);
  for (const path of ["/", "/explore"] as const) {
    const href = buildFeedHref(path, view);
    const signIn = new URL("/signin?returnTo=" + encodeURIComponent(href), origin);
    const destination = new URL(sanitizeReturnPath(signIn.searchParams.get("returnTo")), origin);
    assert.equal(destination.pathname, path);
    assert.deepEqual(parseFeedQuery(destination.searchParams), view);
  }
  assert.deepEqual(rankPublicFeed<RankableProject>([
    project, { ...project, tags: ["transit"] }, { ...project, title: "other" }, { ...project, visibility: "PRIVATE" },
  ], view.sort, now, view), [project]);
  assert.equal(buildSavedFilterHref({ sort: "trending", query: null, tags: [] }), "/");
  for (const path of [["/account", "//bad"], "/\t/other.invalid", "/..//other.invalid", "/\\other.invalid"]) {
    assert.equal(sanitizeReturnPath(path, "/"), "/");
  }
});

it("ranks across candidate pages before applying the 100-card limit", async () => {
  const rows = Array.from({ length: 251 }, (_, i) => ({
    ...project, id: String(i).padStart(3, "0"), title: i === 250 ? "last" : "other", voteCount: i,
  }));
  for (const query of ["last", ""]) {
    const ids = await selectFeedIds(parseFeedQuery({ q: query, sort: "top" }), now, async ({ where, take }) =>
      rows.filter((row) => !where.id || row.id > where.id.gt).slice(0, take));
    assert.equal(ids.length, query ? 1 : 100);
    assert.equal(ids[0], "250");
  }
});

it("reveals only active, enabled badges and the exact owner's eligible pin", () => {
  assert.deepEqual(publicAuthor(author, now), { id: "author", name: "Demo", username: null, accountTier: "FREE", proBadge: false });
  const visible = { ...author, showProBadge: true };
  assert.equal(publicAuthor(visible, now).proBadge, true);
  assert.equal(publicAuthor(visible, new Date("2032-01-01")).proBadge, false);
  assert.equal(publicAuthor({ ...visible, subscriptions: [] }, now).accountTier, "FREE");
  const pin = { id: "pin-1", status: "ACCEPTED", summary: "done", authorId: author.id, project };
  assert.equal(publicPin(author, pin, now)?.href, "/projects/sample#proposal-pin-1");
  assert.equal(publicPin(author, { ...pin, id: "other" }, now), null);
  assert.equal(publicPin(author, { ...pin, authorId: "other" }, now), null);
  assert.equal(publicPin(author, { ...pin, project: { ...project, visibility: "PRIVATE" } }, now), null);
  assert.equal(publicPin(author, pin, new Date("2032-01-01")), null);
  const slot = featuredWhere(now);
  assert.equal(slot.visibility, "PUBLIC");
  assert.deepEqual(slot.status.in, ["OPEN", "EVALUATING"]);
  assert.deepEqual(slot.author.subscriptions.some.OR, [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }]);
  assert.equal(slot.author.subscriptions.some.status, "ACTIVE");
  assert.deepEqual(slot.featuredUntil, { gt: now });
});

it("rejects unverified or mismatched email grants even with a targeted link, preserving unrestricted links", () => {
  const privateProject = { ...project, visibility: "PRIVATE" as const };
  const invite = { token: "synthetic", email: user.email, invitedUserId: user.id };
  const context = { invites: [invite], inviteToken: invite.token, now };
  assert.equal(canAccessProject(user, privateProject, config, context), true);
  assert.equal(canAccessProject({ ...user, emailVerified: null }, privateProject, config, context), false);
  assert.equal(canAccessProject({ ...user, id: "stranger" }, privateProject, config, context), false);
  assert.equal(canAccessProject({ ...user, email: "different@example.com" }, privateProject, config, context), false);
  assert.equal(canAccessProject(null, privateProject, config, context), false);
  assert.equal(canAccessProject(null, privateProject, config, { ...context, invites: [{ token: invite.token }] }), true);
});

it("blocks cross-origin form actions and Stripe even with a live opt-in", () => {
  const env = { APP_URL: origin, BILLING_PROVIDER: "stripe", LIVE_BILLING_ENABLED: "true" };
  const stripeConfig = loadConfig(env);
  assert.equal(stripeConfig.liveBillingEnabled, false);
  assert.equal(createBillingProvider(stripeConfig, env).mode, "disabled");
  assert.equal(validateRuntimeReadiness(stripeConfig, env).ready, false);
  for (const path of ["/signin", "/account", "/api/account/pinned-solution"]) {
    const mutation = (origin: string) => new Request("https://internal.example.com" + path, {
      method: "POST", headers: { origin, cookie: "synthetic=fixture" },
    });
    assert.equal(validateSameOriginMutation(mutation(origin), env).allowed, true);
    assert.equal(validateSameOriginMutation(mutation("https://other.example.com"), env).allowed, false);
  }
});

// Execute the real route exports in this isolated test process. Bind all runtime
// I/O to in-memory fixtures before importing routes, without instantiating Prisma.
const fixtureUrl = "data:text/javascript," + encodeURIComponent(`
  export const fixture = { user: null, config: null };
  export const getCurrentEntitlementUser = async () => fixture.user;
  export const getConfig = () => fixture.config;
  export const db = {};
  export const NextResponse = Response;
`);
const { fixture, db } = await import(fixtureUrl);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (["next/server", "@/lib/auth", "@/lib/config", "@/lib/db"].includes(specifier)) {
      return { url: fixtureUrl, shortCircuit: true };
    }
    if (specifier.startsWith("@/lib/")) {
      const name = specifier === "@/lib/billing" ? "billing/index" : specifier.slice(6);
      return { url: new URL("../src/lib/" + name + ".ts", import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const feed = await import("../src/app/api/projects/route.ts");
const preferences = await import("../src/app/api/account/preferences/route.ts");
const watchlist = await import("../src/app/api/account/watchlist/export/route.ts");
const saved = await import("../src/app/api/account/saved-filters/route.ts");
const pin = await import("../src/app/api/account/pinned-solution/route.ts");
const featured = await import("../src/app/api/projects/[slug]/featured/route.ts");
const detail = await import("../src/app/api/projects/[slug]/route.ts");
const evaluation = await import("../src/app/api/projects/[slug]/solutions/[solutionId]/evaluate/route.ts");
const vote = await import("../src/app/api/projects/[slug]/vote/route.ts");
hooks.deregister();

it("runs GET /api/projects through guest, preview, free, Pro and mixed preview/SSO cases without leaking membership", async () => {
  const request = new Request(origin + "/api/projects?sort=rewards&tag=transit&tag=civic&q=Bus");
  fixture.user = null;
  fixture.config = config;
  assert.equal((await feed.GET(request)).status, 401); // No DB fixture installed yet.
  fixture.config = { ...config, allowReadOnlyPreview: true, enabledSsoProviders: ["google"] };
  assert.equal((await feed.GET(request)).status, 401);
  fixture.config = { ...config, allowReadOnlyPreview: true, requireAuthToBrowse: true };
  assert.equal((await feed.GET(request)).status, 401);
  db.project = {
    async findMany(args: { select?: unknown; where: { visibility: string; tags?: unknown } }) {
      assert.equal(args.where.visibility, "PUBLIC");
      if (args.select) {
        assert.deepEqual(args.where.tags, { hasEvery: ["transit", "civic"] });
        return [project];
      }
      return [{ ...project, author, votes: fixture.user ? [{ userId: user.id }] : [], featuredUntil: now }];
    },
  };
  for (const viewer of [null, { ...user, accountTier: "FREE", hasActiveProSubscription: false }, user]) {
    fixture.config = { ...config, allowReadOnlyPreview: !viewer };
    fixture.user = viewer;
    const response = await feed.GET(request);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/);
    const body = await response.json();
    assert.equal(body.sort, "bounties");
    assert.equal(body.projects[0].viewerHasVoted, !!viewer);
    assert.equal(body.projects[0].author.accountTier, "FREE");
    assert.doesNotMatch(JSON.stringify(body), /subscriptions|pinnedSolutionId|showProBadge|featuredUntil|userId/);
  }
});

it("uses session identity for guidance, guards Pro routes before reads and exports every authorized star", async () => {
  fixture.config = config;
  const patch = (body: object) => new Request(origin, { method: "PATCH", body: JSON.stringify(body) });
  for (const viewer of [null, { ...user, accountTier: "FREE" }, { ...user, hasActiveProSubscription: false }]) {
    fixture.user = viewer;
    const expected = viewer ? 403 : 401;
    assert.equal((await watchlist.GET()).status, expected);
    assert.equal((await saved.GET()).status, expected);
    assert.equal((await pin.PATCH(patch({ solutionId: "pin-1" }))).status, expected);
    assert.equal((await preferences.PATCH(patch({ showProBadge: false }))).status, expected);
  }
  const records = new Map<string, object>();
  db.user = { update: async ({ where, data }: { where: { id: string }; data: object }) => {
    records.set(where.id, data);
    return data;
  } };
  fixture.user = { ...user, accountTier: "FREE" };
  const result = await preferences.PATCH(patch({ userId: "other", feedInstructionsDismissed: true }));
  assert.equal((await result.json()).feedInstructionsDismissed, true);
  assert.deepEqual([...records.keys()], [user.id]);
  fixture.user = { ...user, id: "other" };
  const badge = await preferences.PATCH(patch({ showProBadge: false }));
  assert.equal((await badge.json()).showProBadge, false);
  assert.deepEqual(records.get("other"), { showProBadge: false });
  db.projectStar = { findMany: async (args: { take?: number; where: { userId: string } }) => {
    assert.equal(args.take, undefined);
    assert.equal(args.where.userId, "other");
    return [
      ...Array.from({ length: 201 }, (_, i) => ({ projectId: String(i), project: { ...project, slug: "spec-" + i } })),
      { projectId: "revoked", project: { ...project, slug: "revoked", visibility: "PRIVATE", invites: [] } },
    ];
  } };
  const exported = await watchlist.GET();
  assert.match(exported.headers.get("content-disposition") ?? "", /attachment/);
  assert.match(exported.headers.get("cache-control") ?? "", /private.*no-store/);
  const body = await exported.json();
  assert.equal(body.itemCount, 201);
  assert.equal(body.items[200].slug, "spec-200");
  assert.doesNotMatch(JSON.stringify(body), /revoked|invites|token/);
});

it("persists featured-slot release in the edit handler and filters ineligible legacy slots", async () => {
  const record = {
    ...project, authorId: user.id, visibility: "PUBLIC" as "PUBLIC" | "PRIVATE",
    featuredUntil: null as Date | null, invites: [], _count: { solutions: 0 }, requirements: [],
  };
  const locks: string[] = [];
  const tx = {
    $queryRaw: async (parts: TemplateStringsArray, id: string) => {
      assert.match(parts.join("?"), /FOR NO KEY UPDATE/);
      locks.push(id);
      return [{ id }];
    },
    project: {
      findUnique: async () => ({ ...record }),
      count: async ({ where }: { where: { visibility: string; status: { in: string[] }; authorId: string } }) => {
        assert.equal(where.visibility, "PUBLIC");
        assert.equal(where.authorId, user.id);
        assert.deepEqual(where.status.in, ["OPEN", "EVALUATING"]);
        return 0;
      },
      updateMany: async ({ where, data }: { where: { authorId: string; visibility: string }; data: object }) => {
        assert.equal(where.authorId, user.id);
        assert.equal(where.visibility, "PUBLIC");
        Object.assign(record, data);
        return { count: 1 };
      },
      update: async ({ data }: { data: object }) => Object.assign(record, data),
    },
  };
  db.$transaction = async (run: (client: typeof tx) => unknown) => run(tx);
  db.project = tx.project;
  fixture.config = config;
  fixture.user = user;
  const patch = (body: object) => new Request(origin, { method: "PATCH", body: JSON.stringify(body) });
  const context = { params: Promise.resolve({ slug: project.slug }) };
  assert.equal((await featured.PATCH(patch({ featured: true }), context)).status, 200);
  assert.ok(record.featuredUntil instanceof Date);
  assert.equal((await detail.PATCH(patch({ visibility: "PRIVATE" }), context)).status, 200);
  assert.equal(record.visibility, "PRIVATE");
  assert.equal(record.featuredUntil, null);
  assert.deepEqual(locks, [user.id, project.id]);
  record.featuredUntil = now;
  assert.equal((await detail.PATCH(patch({ visibility: "PUBLIC" }), context)).status, 200);
  assert.equal(record.featuredUntil, null);
  assert.equal(record.voteCount, project.voteCount);
});

it("restricted detail API rejects guests without looking up a slug or caching a response", async () => {
  fixture.config = loadConfig({ REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: "member@example.org" });
  fixture.user = null;
  db.project = { findUnique: async () => assert.fail("unexpected database read") };
  const response = await detail.GET(new Request(origin + "/api/projects/item?invite=synthetic"), {
    params: Promise.resolve({ slug: "item" }),
  });
  assert.equal(response.status, 401);
  assert.match(response.headers.get("Cache-Control") ?? "", /private, no-store/);
  assert.equal(response.headers.get("Vary"), "Cookie");
});

it("serializes acceptance on the project and stops a stale contender before touching proposals", async () => {
  fixture.config = config;
  fixture.user = user;
  const proposal = { id: "candidate", authorId: "builder", projectId: project.id, status: "SUBMITTED" };
  db.project = { findUnique: async () => ({ ...project, authorId: user.id, requirements: [], invites: [] }) };
  db.solution = { findUnique: async () => proposal };
  for (const winner of [false, true]) {
    const calls: string[] = [];
    const tx = {
      $queryRaw: async (query: TemplateStringsArray, id: string) => {
        assert.match(query.join("?"), /FROM "Project".*status IN \('OPEN', 'EVALUATING'\)\s+FOR NO KEY UPDATE/);
        assert.equal(id, project.id);
        calls.push("lock");
        return winner ? [{ id }] : [];
      },
      project: { updateMany: async () => { calls.push("project"); return { count: 1 }; } },
      solution: {
        updateMany: async () => { calls.push("proposal"); return { count: 1 }; },
        findUniqueOrThrow: async () => ({ ...proposal, status: "ACCEPTED" }),
      },
    };
    db.$transaction = (work: (client: typeof tx) => Promise<unknown>) => work(tx);
    const response = await evaluation.POST(new Request(origin + "/api/projects/sample/solutions/candidate/evaluate", {
      method: "POST", body: JSON.stringify({ action: "ACCEPT" }),
    }), { params: Promise.resolve({ slug: project.slug, solutionId: proposal.id }) });
    assert.equal(response.status, winner ? 200 : 409);
    assert.deepEqual(calls, winner ? ["lock", "proposal", "project", "proposal"] : ["lock"]);
  }
});

it("locks before rechecking a concurrent privacy change and refuses the vote", async () => {
  fixture.config = config;
  fixture.user = user;
  db.project = { findUnique: async () => ({ ...project, invites: [] }) };
  const observed: string[] = [];
  db.$transaction = async (fn: (tx: unknown) => Promise<unknown>, options: unknown) => {
    assert.deepEqual(options, { isolationLevel: "ReadCommitted" });
    return fn({
      async $queryRaw(query: TemplateStringsArray, id: string) {
        assert.match(query.join("?"), /FROM "Project".*FOR NO KEY UPDATE/);
        assert.equal(id, project.id);
        observed.push("lock");
        return [{ id }];
      },
      project: { findUnique: async () => {
        observed.push("read");
        return { visibility: "PRIVATE", status: "OPEN" };
      } },
    });
  };
  const res = await vote.POST(new Request(origin + "/api/projects/sample/vote", { method: "POST" }),
    { params: Promise.resolve({ slug: project.slug }) });
  assert.equal(res.status, 403);
  assert.deepEqual(observed, ["lock", "read"]);
});
