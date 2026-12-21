import assert from "node:assert/strict";
import { it } from "node:test";
import type { AccountStarredRecord } from "../src/lib/account-summary.ts";
import { loadConfig } from "../src/lib/config.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";
import {
  buildAuthorizedWatchlistExport,
  createSavedFilter,
  deleteSavedFilter,
  listSavedFilters,
  MAX_SAVED_FILTERS_PER_USER,
  resolveVisiblePinnedSolution,
  toggleProjectFeaturedPlacement,
  updatePinnedPublicSolution,
  type FeaturedProjectContext,
  type FeaturedProjectRepository,
  type PinnedSolutionCandidate,
  type PinnedSolutionRepository,
  type SavedFilterRecord,
  type SavedFilterRepository,
} from "../src/lib/pro-membership-service.ts";
import { updateProjectWithRequirements, type CreatedProjectRecord } from "../src/lib/projects-service.ts";

const now = new Date("2030-01-01T12:00:00.000Z");
const config = loadConfig({ PLATFORM_MODE: "hosted", BILLING_PROVIDER: "disabled", APP_URL: "https://requirements.example" });
const member: EntitlementUser = {
  id: "member",
  email: "member@example.com",
  emailVerified: now,
  role: "USER",
  accountTier: "PRO",
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: true,
};
const otherMember: EntitlementUser = { ...member, id: "other", email: "other@example.com" };
const lapsedMember: EntitlementUser = { ...member, hasActiveProSubscription: false };

it("releases a featured slot when its project becomes private and keeps retries within the original window", async () => {
  type Project = CreatedProjectRecord & FeaturedProjectContext & { voteCount: number };
  const first: Project = {
    id: "first-project",
    slug: "first-project",
    authorId: member.id,
    title: "First project",
    description: "Description of the first project",
    deliverable: "Synthetic deliverable",
    tags: [],
    visibility: "PUBLIC",
    status: "OPEN",
    requirements: [],
    featuredUntil: null,
    voteCount: 12,
  };
  const second = { ...first, id: "second-project", slug: "second-project", title: "Second project", voteCount: 4 };
  const projects = new Map([first, second].map((project) => [project.id, project] as const));
  const repo: FeaturedProjectRepository = {
    async countActiveFeaturedByUser(userId, excludeProjectId, date) {
      return [...projects.values()].filter((project) =>
        project.authorId === userId && project.id !== excludeProjectId && project.visibility === "PUBLIC" &&
        (project.status === "OPEN" || project.status === "EVALUATING") &&
        project.featuredUntil && project.featuredUntil > date,
      ).length;
    },
    async setFeaturedUntil(projectId, featuredUntil) {
      const project = projects.get(projectId);
      assert.ok(project);
      project.featuredUntil = featuredUntil;
      return { id: projectId, featuredUntil };
    },
  };
  const toggle = (user: EntitlementUser | null, project: Project, featured: boolean, date = now) =>
    toggleProjectFeaturedPlacement({ user, project, rawBody: { featured }, config, repo, now: date });

  assert.equal((await toggle(null, first, true)).statusCode, 401);
  assert.equal((await toggle(lapsedMember, first, true)).statusCode, 403);
  assert.equal((await toggle(otherMember, first, true)).statusCode, 403);
  const firstWindow = await toggle(member, first, true);
  assert.deepEqual(firstWindow, { ok: true, statusCode: 200, featuredUntil: new Date("2030-01-08T12:00:00.000Z") });
  assert.deepEqual(await toggle(member, first, true, new Date("2030-01-02T12:00:00.000Z")), firstWindow);
  assert.equal((await toggle(member, second, true)).statusCode, 409);

  const edited = await updateProjectWithRequirements({
    user: member,
    existingProject: first,
    rawBody: { visibility: "PRIVATE" },
    config,
    repo: {
      async updateProject(id, data) {
        const project = projects.get(id);
        assert.ok(project);
        assert.equal(data.visibility, "PRIVATE");
        assert.equal(data.featuredUntil, null);
        project.visibility = data.visibility;
        project.featuredUntil = data.featuredUntil;
        return project;
      },
    },
  });

  assert.equal(edited.statusCode, 200);
  assert.equal((await toggle(otherMember, first, true)).statusCode, 404);
  assert.equal((await toggle(member, first, true)).statusCode, 400);
  assert.equal((await toggle(member, second, true)).statusCode, 200);
  assert.equal(first.featuredUntil, null);
  assert.deepEqual([first.voteCount, second.voteCount], [12, 4]);
  assert.deepEqual(await toggle(member, second, false), { ok: true, statusCode: 200, featuredUntil: null });
});

it("returns a conflict when the featured project becomes ineligible before it can be written", async () => {
  const outcome = await toggleProjectFeaturedPlacement({
    user: member,
    project: { id: "race", slug: "race", authorId: member.id, visibility: "PUBLIC", status: "EVALUATING", featuredUntil: null },
    rawBody: { featured: true },
    now,
    config,
    repo: {
      async countActiveFeaturedByUser() { return 0; },
      async setFeaturedUntil() { return null; },
    },
  });
  assert.equal(outcome.statusCode, 409);
});

it("gates personal filters on membership and scopes reads, writes and the cap to their owner", async () => {
  const store: SavedFilterRecord[] = [];
  const repo: SavedFilterRepository = {
    async listByUser(userId) { return store.filter((filter) => filter.userId === userId); },
    async countByUser(userId) { return store.filter((filter) => filter.userId === userId).length; },
    async createFilter(data) {
      const filter = { ...data, id: `filter-${store.length}`, createdAt: now };
      store.push(filter);
      return filter;
    },
    async deleteOwnedFilter(filterId, userId) {
      const index = store.findIndex((filter) => filter.userId === userId && filter.id === filterId);
      if (index < 0) return false;
      store.splice(index, 1);
      return true;
    },
  };
  const rawBody = { name: "Transit and GIS", query: " accessibility ", tags: ["Transit", "gis", "transit"], sort: "top" };
  assert.equal((await createSavedFilter({ user: lapsedMember, rawBody, repo })).statusCode, 403);
  assert.equal(store.length, 0);
  assert.equal((await listSavedFilters({ user: null, repo })).statusCode, 401);

  for (let i = 0; i < MAX_SAVED_FILTERS_PER_USER; i += 1) {
    assert.equal((await createSavedFilter({ user: member, rawBody, repo })).statusCode, 201);
  }
  assert.equal((await createSavedFilter({ user: member, rawBody, repo })).statusCode, 409);
  const own = await createSavedFilter({ user: otherMember, rawBody, repo });
  assert.ok(own.ok);
  assert.deepEqual(own.filter.tags, ["transit", "gis"]);
  assert.equal(own.filter.query, "accessibility");
  assert.deepEqual(await listSavedFilters({ user: otherMember, repo }), { ok: true, statusCode: 200, filters: [own.filter] });
  assert.equal((await deleteSavedFilter({ user: lapsedMember, filterId: store[0].id, repo })).statusCode, 403);
  assert.equal((await deleteSavedFilter({ user: otherMember, filterId: store[0].id, repo })).statusCode, 404);
  assert.equal((await deleteSavedFilter({ user: member, filterId: store[0].id, repo })).statusCode, 200);
});

it("exports public stars and currently authorized private stars without invite metadata", () => {
  const authorized = { invitedUserId: member.id, token: "invite-secret", expiresAt: new Date("2030-01-02T00:00:00.000Z") };
  const star = (slug: string, extras: Partial<AccountStarredRecord["project"]> = {}): AccountStarredRecord => ({
    projectId: slug,
    project: { id: slug, slug, title: slug, visibility: "PRIVATE", status: "OPEN", authorId: otherMember.id, voteCount: 0, ...extras },
  });
  const stars = [
    star("public-spec", { visibility: "PUBLIC" }),
    star("owned-private", { authorId: member.id }),
    star("invited-private", { invites: [authorized] }),
    star("expired-private", { invites: [{ ...authorized, expiresAt: now }] }),
    star("revoked-private", { invites: [{ ...authorized, revokedAt: now }] }),
    star("token-only-private", { invites: [{ token: "saved-token-secret" }] }),
    star("accepted-solver-private", { acceptedSolutionAuthorId: member.id }),
    star("draft-public", { visibility: "PUBLIC", status: "DRAFT" }),
  ];
  const result = buildAuthorizedWatchlistExport({ user: member, stars, config, now });
  assert.ok(result.ok);
  assert.equal(result.payload.itemCount, 4);
  assert.deepEqual(result.payload.items.map((item) => item.slug), ["public-spec", "owned-private", "invited-private", "accepted-solver-private"]);
  assert.equal(result.payload.items[2].url, "https://requirements.example/projects/invited-private");
  assert.doesNotMatch(JSON.stringify(result.payload), /invite-secret|saved-token-secret|revoked-private|expired-private/);
  assert.equal(buildAuthorizedWatchlistExport({ user: lapsedMember, stars, config, now }).statusCode, 403);
});

it("pins and displays only the member's selected, accepted public solution", async () => {
  let solution: PinnedSolutionCandidate = {
    id: "public-solution",
    authorId: member.id,
    status: "ACCEPTED",
    summary: "Synthetic summary",
    project: { slug: "public-project", title: "Public project", visibility: "PUBLIC" },
  };
  const pins = new Map<string, string | null>();
  const repo: PinnedSolutionRepository = {
    async findSolutionById(solutionId) { return solutionId === solution.id ? solution : null; },
    async setPinnedSolution(userId, solutionId) { pins.set(userId, solutionId); },
  };
  const select = (user: EntitlementUser, solutionId: string | null) =>
    updatePinnedPublicSolution({ user, rawBody: { solutionId }, repo });

  assert.equal((await select(lapsedMember, solution.id)).statusCode, 403);
  assert.equal((await select(otherMember, solution.id)).statusCode, 404);
  assert.equal((await select(member, solution.id)).statusCode, 200);
  const owner = { ...member, pinnedSolutionId: pins.get(member.id) };
  assert.equal(resolveVisiblePinnedSolution(owner, solution), solution);
  assert.equal(resolveVisiblePinnedSolution({ ...owner, hasActiveProSubscription: false }, solution), null);
  assert.equal(resolveVisiblePinnedSolution(owner, { ...solution, id: "other-solution" }), null);
  assert.equal(resolveVisiblePinnedSolution(owner, { ...solution, authorId: otherMember.id }), null);

  solution = { ...solution, project: { ...solution.project, visibility: "PRIVATE" } };
  assert.equal((await select(member, solution.id)).statusCode, 400);
  assert.equal(resolveVisiblePinnedSolution(owner, solution), null);
  assert.equal((await select(member, null)).statusCode, 200);
  assert.equal(pins.get(member.id), null);
});
