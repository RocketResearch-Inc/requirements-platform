import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { loadConfig } from "../src/lib/config.ts";

const stub = "data:text/javascript," + encodeURIComponent(`
  export const fixture = {};
  export const db = {};
  export const getCurrentEntitlementUser = async () => fixture.user;
  export const getConfig = () => fixture.config;
  export const enforceWriteRateLimit = async () => fixture.limited ? new Response(null,{status:429}) : null;
`);
const { fixture, db } = await import(stub);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "next/server") return next("next/server.js", context);
    if (["@/lib/auth", "@/lib/db", "@/lib/config", "@/lib/write-rate-limit"].includes(specifier)) {
      return { url: stub, shortCircuit: true };
    }
    if (specifier.startsWith("@/lib/")) {
      return { url: new URL("../src/lib/" + specifier.slice(6) + ".ts", import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { POST, GET } = await import("../src/app/api/reports/route.ts");
const { PATCH } = await import("../src/app/api/reports/[reportId]/route.ts");
const { POST: discuss } = await import("../src/app/api/projects/[slug]/comments/route.ts");
const { GET: notifications } = await import("../src/app/api/account/notifications/route.ts");
hooks.deregister();

const member = { id: "viewer", email: "user@example.invalid", emailVerified: new Date(), role: "USER" };
const project = { id: "project-id", slug: "slug", authorId: "owner", status: "OPEN",
  visibility: "PUBLIC", acceptedSolution: null, invites: [{ token: "legacy", invitedUserId: null, email: null }] };
const solution = { project, authorId: "builder", status: "SUBMITTED" };
const url = "https://example.invalid/api/reports";
const saved = new Set<string>();
db.project = { findUnique: async ({ where }: { where: { id?: string; slug?: string } }) =>
  where.id === project.id || where.slug === project.slug ? project : null };
db.solution = { findUnique: async () => solution };
db.solutionComment = { findUnique: async () => ({ solution }) };
db.projectImage = db.servicePledge = { findUnique: async () => ({ project }) };
type Row = { reporterId: string; targetId: string; targetType: string };
const key = (row: Row) => [row.reporterId, row.targetId, row.targetType].join("/");
db.abuseReport = {
  findFirst: async ({ where }: { where: Row }) => saved.has(key(where)),
  create: async ({ data }: { data: Row }) => {
    assert.equal("inviteToken" in data, false);
    saved.add(key(data));
    return { ...data, id: "receipt", status: "OPEN", createdAt: new Date() };
  },
};
const body = (targetType: string, targetId = "target") =>
  JSON.stringify({ targetType, targetId, reason: "SPAM", details: "Private evidence here", inviteToken: "legacy" });
const post = (input: string) => POST(new Request(url, { method: "POST", body: input }));
test.beforeEach(() => {
  fixture.config = loadConfig({ REQCORE_ACCESS_MODE: "self-enroll-beta" });
  fixture.user = member;
  fixture.limited = false;
  project.visibility = "PUBLIC";
  solution.status = "SUBMITTED";
  saved.clear();
});

test("report routes check role, session and rate limits before reading input", async () => {
  const patch = () => PATCH(new Request(url, { method: "PATCH", body: "invalid" }),
    { params: Promise.resolve({ reportId: "id" }) });
  fixture.user = null;
  assert.equal((await post("invalid")).status, 401);
  assert.equal((await GET(new Request(url))).status, 401);
  assert.equal((await patch()).status, 401);
  fixture.user = member;
  assert.equal((await GET(new Request(url))).status, 403);
  assert.equal((await patch()).status, 403);
  fixture.limited = true;
  assert.equal((await post("invalid")).status, 429);
  fixture.user = { ...member, role: "ADMIN" };
  assert.equal((await patch()).status, 429);
});

test("missing, private and legacy-link targets are indistinguishable in beta", async () => {
  project.visibility = "PRIVATE";
  const missing = await post(body("PROJECT", "absent"));
  assert.equal(missing.status, 404);
  const message = await missing.text();
  for (const type of ["PROJECT", "SOLUTION", "COMMENT", "IMAGE", "PLEDGE"]) {
    const result = await post(body(type, project.id));
    assert.equal(result.status, 404);
    assert.equal(await result.text(), message);
    assert.match(result.headers.get("cache-control") ?? "", /private, no-store/);
  }
  assert.equal(saved.size, 0);
});

test("only visible proposals and their comments can be flagged", async () => {
  for (const type of ["SOLUTION", "COMMENT"]) {
    solution.status = "SUBMITTED";
    fixture.user = member;
    assert.equal((await post(body(type))).status, 404);
    for (const id of ["builder", "owner", "admin"]) {
      fixture.user = { ...member, id, role: id === "admin" ? "ADMIN" : "USER" };
      assert.equal((await post(body(type))).status, 201);
    }
    fixture.user = member;
    solution.status = "ACCEPTED";
    assert.equal((await post(body(type))).status, 201);
  }
});

test("project aliases share an open flag and the receipt omits private evidence", async () => {
  const result = await post(body("PROJECT", project.slug));
  assert.equal(result.status, 201);
  const receipt = await result.text();
  assert.doesNotMatch(receipt, /legacy|evidence|reporterId/);
  assert.equal(JSON.parse(receipt).report.targetId, project.id);
  assert.equal((await post(body("PROJECT", project.id))).status, 409);
  assert.equal(saved.size, 1);
});

test("moderation JSON rejects malformed, unbounded and null payloads", async () => {
  for (const invalid of ["{", "null"]) assert.equal((await post(invalid)).status, 400);
  const result = await post("雪".repeat(6000));
  assert.equal(result.status, 413);
  assert.match(result.headers.get("cache-control") ?? "", /private, no-store/);
  assert.equal(saved.size, 0);
});

test("only visible, non-hidden discussion comments are reportable", async () => {
  const original = db.solutionComment;
  try {
    db.solutionComment = { findUnique: async () => null };
    db.projectComment = { findUnique: async () => ({ project, hiddenAt: null }) };
    const payload = body("COMMENT", "discussion123");
    project.visibility = "PRIVATE";
    assert.equal((await post(payload)).status, 404);
    project.visibility = "PUBLIC";
    assert.equal((await post(payload)).status, 201);
    assert.equal((await post(payload)).status, 409);
    db.projectComment.findUnique = async () => ({ project, hiddenAt: new Date() });
    assert.equal((await post(payload)).status, 404);
    db.projectComment.findUnique = async () => null;
    assert.equal((await post(payload)).status, 404);
    assert.equal(saved.size, 1);
  } finally {
    db.solutionComment = original;
    delete db.projectComment;
  }
});

test("anonymous discussion POST conceals inaccessible projects before parsing input", async () => {
  fixture.user = null;
  fixture.config = loadConfig({ REQCORE_ACCESS_MODE: "self-enroll-beta", REQUIRE_AUTH_TO_BROWSE: "false" });
  const attempt = (slug: string) => discuss(new Request(url, { method: "POST", body: "invalid" }),
    { params: Promise.resolve({ slug }) });
  assert.equal((await attempt(project.slug)).status, 401);
  project.visibility = "PRIVATE";
  const denied = await attempt(project.slug);
  const missing = await attempt("missing");
  assert.equal(denied.status, 404);
  assert.equal(missing.status, 404);
  assert.equal(await denied.text(), await missing.text());
  assert.match(denied.headers.get("cache-control") ?? "", /private, no-store/);
});

test("discussion and invite notifications require the same bound identity", async () => {
  const empty = async () => [];
  db.solution.findMany = db.solutionComment.findMany = empty;
  let discussion: any, invite: any;
  db.projectComment = { findMany: async ({where}: {where: any}) => { discussion = where.project.OR[1].AND[1].OR; return []; } };
  db.projectInvite = { findMany: async ({where}: {where: any}) => { invite = where; return []; } };
  assert.equal((await notifications()).status, 200);
  assert.deepEqual(discussion[0], { visibility: "PUBLIC", status: { not: "DRAFT" } });
  assert.equal(discussion[1].visibility, "PRIVATE");
  const active = discussion[2].invites.some;
  assert.equal(active.revokedAt, null);
  assert.deepEqual(active.AND, invite.AND);
  assert.deepEqual(active.AND[0].OR, [{
    email: { equals: member.email, mode: "insensitive" },
    OR: [{ invitedUserId: null }, { invitedUserId: member.id }],
  }]);
  assert(active.AND[1].OR[1].expiresAt.gt instanceof Date);
});
