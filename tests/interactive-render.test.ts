import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { loadConfig } from "../src/lib/config.ts";
import { BETA_TERMS_VERSION } from "../src/lib/beta-access.ts";

// Render the actual server components with React. Substitute navigation and
// data boundaries only. No Next dev server, Auth.js runtime or Prisma instance.
const runtime = "data:text/javascript," + encodeURIComponent(`
  export const fixture = {};
  export const db = {};
  export const getConfig = () => fixture.config;
  export const pendingBetaUserId = async () => fixture.pending;
  export const enrollBeta = () => { throw new Error("unexpected enrollment"); };
  export const getCurrentEntitlementUser = async () => fixture.user;
  export const redirect = (path) => { throw new Error(path); };
  export const notFound = () => { throw new Error("404"); };
  export const useRouter = () => ({});
  export const signIn = () => { throw new Error("unexpected sign-in"); };
  export const signOut = () => { throw new Error("unexpected sign-out"); };
  export default "a";
`);
const { fixture, db } = await import(runtime);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (["next/link", "next/navigation", "@/lib/auth", "@/lib/db", "@/lib/config"].includes(specifier)) {
      return { shortCircuit: true, url: runtime };
    }
    if (specifier.startsWith("@/")) {
      const ext = specifier.startsWith("@/components") ? ".tsx" : ".ts";
      return { shortCircuit: true, url: new URL("../src/" + specifier.slice(2) + ext, import.meta.url).href };
    }
    if (specifier.startsWith("./") && !specifier.endsWith(".ts") && context.parentURL?.endsWith(".tsx")) {
      return { shortCircuit: true, url: new URL(specifier + ".tsx", context.parentURL).href };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (!url.endsWith(".tsx")) return next(url, context);
    const fileName = fileURLToPath(url);
    const result = ts.transpileModule(readFileSync(fileName, "utf8"), {
      fileName, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, jsx: ts.JsxEmit.ReactJSX },
    });
    assert.equal(result.diagnostics?.length, 0, "TSX syntax errors in " + fileName);
    return { shortCircuit: true, format: "module", source: result.outputText };
  },
});
const load = (path: string) => import(new URL("../src/" + path + ".tsx", import.meta.url).href);
const { default: SignIn } = await load("app/(auth)/signin/page");
const { default: Privacy } = await load("app/privacy/page");
const { default: ModerationPolicy } = await load("app/moderation/page");
const { default: Home } = await load("app/page");
const { default: Explore } = await load("app/explore/page");
const { default: Account } = await load("app/account/page");
const { default: Detail } = await load("app/projects/[slug]/page");
const { default: Edit } = await load("app/projects/[slug]/edit/page");
hooks.deregister();

const config = loadConfig({ APP_URL: "https://app.example.invalid", BILLING_PROVIDER: "disabled",
  AUTH_GOOGLE_ID: "synthetic", AUTH_GOOGLE_SECRET: "fixture" });
const pro = { id: "viewer", role: "USER", email: "demo@example.com", emailVerified: new Date(),
  accountTier: "PRO", hasActiveProSubscription: true, pinnedSolutionId: "solution", showProBadge: true };
const author = { id: pro.id, username: "builder", name: "Builder", showProBadge: true,
  pinnedSolutionId: pro.pinnedSolutionId, subscriptions: [{ plan: "PRO", status: "ACTIVE", currentPeriodEnd: null }] };
const project = { id: "project", slug: "project", visibility: "PUBLIC", status: "OPEN", authorId: pro.id, author,
  title: "Transit access", description: "Station guide", deliverable: "A guide", tags: ["transit", "civic"],
  voteCount: 8, createdAt: new Date(), featuredUntil: null, images: [], votes: [], stars: [], invites: [],
  solutions: [], servicePledges: [], requirements: [], bounty: null, _count: { requirements: 0, solutions: 0, stars: 0, servicePledges: 0, images: 0 } };
const filter = { id: "filter", name: "Local transit", query: "guide", tags: project.tags, sort: "top" };
const solution = { id: pro.pinnedSolutionId, authorId: pro.id, status: "ACCEPTED", summary: "Accessible route",
  project: { slug: "work", title: "Transit work", visibility: "PUBLIC", status: "ACCEPTED" } };
const context = { params: Promise.resolve({ slug: project.slug }), searchParams: Promise.resolve({}) };

it("renders exactly Sign In, public privacy text and a safe error without exposing provider details", async () => {
  fixture.config = config;
  fixture.user = null;
  const html = renderToStaticMarkup(await SignIn({ searchParams: Promise.resolve({
    returnTo: ["/account", "//invalid"], error: "sensitive-fixture",
  }) }));
  assert.match(html, /aria-label="Sign In with Google"[^>]*>Sign In with Google<\/button>/);
  assert.match(html, /role="alert"/);
  assert.doesNotMatch(html, /sensitive-fixture/);
  assert.match(html, /href="\/privacy"/);
  const notice = renderToStaticMarkup(createElement(Privacy));
  assert.match(notice, /openid email profile/);
  assert.match(notice, /without signing in/);
  assert.match(notice, /sessionStorage/);
  assert.match(notice, /Pro Supporter badge is visible by default/);
  assert.match(notice, /You can hide it in your account/);
});

it("renders both interactive feed paths with anonymous browsing, auth gating when configured, guide, tags, sponsored placement and error state", async () => {
  const params = { searchParams: Promise.resolve({ q: "guide", tag: ["transit", "civic"], sort: "top" }) };
  for (const [page, path] of [[Home, "/"], [Explore, "/explore"]] as const) {
    const element = await page(params);
    fixture.config = { ...config, requireAuthToBrowse: true };
    fixture.user = null;
    await assert.rejects(element.type(element.props), { message: "/signin?returnTo=" + encodeURIComponent(path + "?sort=top&q=guide&tag=transit&tag=civic") });
    fixture.config = config;
    db.project = { findMany: async () => [project], findFirst: async () => project, findUnique: async () => project };
    db.solution = { groupBy: async () => [], findMany: async () => [solution], count: async () => 1 };
    db.savedFilter = { findMany: async () => [filter] };
    // Anonymous guests can browse the public feed when requireAuthToBrowse is false
    const guestHtml = renderToStaticMarkup(await element.type(element.props));
    assert.match(guestHtml, /Transit access/);
    assert.match(guestHtml, /Sign In to Post &amp; Vote/);
    for (const dismissed of [false, true]) {
      fixture.user = { ...pro, feedInstructionsDismissedAt: dismissed ? new Date() : null };
      const html = renderToStaticMarkup(await element.type(element.props));
      assert.match(html, dismissed ? /Show feed guide/ : /Dismiss Requirements Feed instructions/);
      assert.match(html, /SPONSORED PLACEMENT/);
      assert.match(html, /tag=transit&amp;tag=civic/);
      assert.match(html, /Pro Supporter/);
      assert.match(html, /Local transit/);
    }
    db.project.findMany = async () => { throw new Error("synthetic outage"); };
    const unavailable = renderToStaticMarkup(await element.type(element.props));
    assert.match(unavailable, /Try again/);
    assert.doesNotMatch(unavailable, /Post the first|synthetic outage/);
  }
});

it("shows account tools, pin deep links and edit controls only when eligible", async () => {
  fixture.config = config;
  db.project = { findMany: async () => [project], findUnique: async () => project };
  db.solution = { groupBy: async () => [], findMany: async () => [solution], count: async () => 1 };
  db.savedFilter = { findMany: async () => [filter] };
  db.projectInvite = db.projectStar = db.servicePledge = { findMany: async () => [] };
  for (const active of [true, false]) {
    fixture.user = { ...pro, hasActiveProSubscription: active };
    const html = renderToStaticMarkup(await Account({ searchParams: Promise.resolve({}) }));
    assert.equal(html.includes("/api/account/watchlist/export"), active);
    // The ordinary My Proposals link remains available when Pro lapses.
    assert.match(html, /href="\/projects\/work#proposal-solution"/);
    assert.equal(html.includes("View Pinned"), active);
    assert.equal(html.includes("Local transit"), active);
    const edit = renderToStaticMarkup(await Edit(context));
    assert.equal(edit.includes("Feature in Sponsored Slot"), active);
  }
  fixture.user = null;
  const detail = renderToStaticMarkup(await Detail(context));
  assert.match(detail, /Pinned work/);
  assert.match(detail, /\/projects\/work#proposal-solution/);
  assert.match(detail, /Pro Supporter/);
  db.project.findUnique = async () => ({ ...project, author: { ...author, subscriptions: [] } });
  const lapsed = renderToStaticMarkup(await Detail(context));
  assert.doesNotMatch(lapsed, /Pinned work|Pro Supporter/);
});

it("restricted detail gates guests before project lookup and does not put the invite in returnTo", async () => {
  fixture.config = loadConfig({
    REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: "cohort@example.org",
    AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture",
  });
  fixture.user = null;
  db.project = { findUnique: async () => assert.fail("guest project lookup") };
  await assert.rejects(Detail({ ...context, searchParams: Promise.resolve({ invite: "synthetic-link" }) }),
    (error: Error) => error.message === "/signin?returnTo=%2Fprojects%2Fproject");
  const notice = renderToStaticMarkup(createElement(Privacy));
  assert.match(notice, /Only signed-in beta members/);
  assert.match(notice, /Older unrestricted links do not grant access/);
  assert.doesNotMatch(notice, /cohort@example|Anyone with a valid unrestricted share link/);
  const signIn = renderToStaticMarkup(await SignIn({ searchParams: Promise.resolve({}) }));
  assert.match(signIn, /Restricted beta/);
  assert.doesNotMatch(signIn, /cohort@example/);
});

it("requires approved beta terms and suppresses cross-account draft restoration prompts", async (t) => {
  const previous = process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
  t.after(() => {
    if (previous === undefined) delete process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
    else process.env.REQCORE_APPROVED_BETA_TERMS_VERSION = previous;
    fixture.pending = null;
  });
  fixture.user = null;
  fixture.pending = "fixture-account-id";
  fixture.config = loadConfig({ REQCORE_ACCESS_MODE: "self-enroll-beta", AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture" });
  const signInParams = { searchParams: Promise.resolve({ draft: "1" }) };

  delete process.env.REQCORE_APPROVED_BETA_TERMS_VERSION;
  const closed = renderToStaticMarkup(await SignIn(signInParams));
  assert.match(closed, /Beta enrollment is currently closed/);
  assert.doesNotMatch(closed, /Sign In with Google|name="terms"|saved draft/);

  process.env.REQCORE_APPROVED_BETA_TERMS_VERSION = BETA_TERMS_VERSION;
  const html = renderToStaticMarkup(await SignIn(signInParams));
  assert.equal(html.match(/type="checkbox"/g)?.length, 3);
  assert.equal(html.match(/required=""/g)?.length, 3);
  assert.match(html, /name="terms"/);
  assert.match(html, /href="\/terms"/);
  assert.match(html, /Decline and sign out/);
  assert.doesNotMatch(html, /Sign In with Google|fixture-account-id|invited to this beta|saved draft/);

  fixture.config = loadConfig({
    REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: "cohort@example.org",
    AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture",
  });
  const invited = renderToStaticMarkup(await SignIn(signInParams));
  assert.equal(invited.match(/type="checkbox"/g)?.length, 2);
  assert.doesNotMatch(invited, /name="terms"|saved draft/);

  fixture.pending = null;
  fixture.config = config;
  assert.match(renderToStaticMarkup(await SignIn(signInParams)), /saved draft/);
});

it("keeps role shortcuts in the isolated local demo only", async () => {
  process.env.REQCORE_LOCAL_EXAMPLES = "1";
  try {
    fixture.user = null;
    fixture.config = loadConfig({ AUTH_DEV_LOGIN: "true" });
    const html = renderToStaticMarkup(await SignIn(context));
    assert.match(html, /Explore as requester/);
    assert.match(html, /Explore as builder/);
    assert.doesNotMatch(html, /example.com/);
    fixture.config = loadConfig({ AUTH_DEV_LOGIN: "true", NODE_ENV: "production" });
    assert.doesNotMatch(renderToStaticMarkup(await SignIn(context)), /Explore as requester|Explore as builder/);
  } finally {
    delete process.env.REQCORE_LOCAL_EXAMPLES;
  }
});

it("renders public reporting guidance and links the moderation policy during sign-in", async () => {
  fixture.config = loadConfig({ REQCORE_ACCESS_MODE: "self-enroll-beta", AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture" });
  fixture.user = null;
  fixture.pending = null;
  const policy = renderToStaticMarkup(createElement(ModerationPolicy));
  assert.doesNotMatch(policy, /mailto:/);
  assert.doesNotMatch(policy, /href="\/admin|href="\/api|beta\.example|<form/);
  const signin = renderToStaticMarkup(await SignIn(context));
  const privacy = renderToStaticMarkup(createElement(Privacy));
  for (const html of [signin, privacy]) {
    assert.match(html, /href="\/moderation"/);
    assert.doesNotMatch(html, /Pending Owner|not configured yet|join the beta|pre-launch|mock rewards|design preview/i);
  }
  fixture.pending = "pending-member";
  fixture.config = loadConfig({
    REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: "cohort@example.org",
    AUTH_GOOGLE_ID: "fixture", AUTH_GOOGLE_SECRET: "fixture",
  });
  const enroll = renderToStaticMarkup(await SignIn(context));
  assert.match(enroll, /href="\/moderation"/);
  assert.match(enroll, /Join Requirements/);
  fixture.pending = null;
});

it("links the public policy from navigation and the report form without passing private context", () => {
  const source = (file: string) => readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
  assert.match(source("app/layout.tsx"), /href="\/moderation"[^>]*>Moderation policy/);
  const form = source("components/ReportButton.tsx");
  assert.match(form, /href="\/moderation#how-to-report" target="_blank" rel="noopener noreferrer"/);
  assert.match(form, /href="\/moderation#contact" referrerPolicy="no-referrer"/);
});

it("pages enrolled shares by project and rechecks recipient bindings before displaying titles", async () => {
  fixture.config = loadConfig({ PLATFORM_MODE: "hosted", REQCORE_ACCESS_MODE: "self-enroll-beta" });
  fixture.user = pro;
  db.solution = { findMany: async () => [], count: async () => 0 };
  db.savedFilter = db.projectStar = db.servicePledge = { findMany: async () => [] };
  db.projectInvite = { findMany: async () => assert.fail("unexpected raw invite pagination") };
  db.project = { findMany: async (query: any) => {
    if (!query.where.invites) return [];
    assert.equal(query.where.invites.some.revokedAt, null);
    assert.equal(query.where.invites.some.AND[0].OR[0].invitedUserId, pro.id);
    assert.equal(query.select.invites.take, 1);
    assert.equal(query.skip, 50);
    assert.equal(query.take, 51);
    return Array.from({ length: 51 }, (_, i) => ({
      ...project, id: String(i), authorId: "owner", visibility: "PRIVATE", title: "Fixture " + i + " end",
      invites: [{ id: String(i), email: i === 1 ? "other@example.com" : pro.email, invitedUserId: i === 1 ? "other" : pro.id,
        expiresAt: null, revokedAt: null }],
    }));
  } };
  const html = renderToStaticMarkup(await Account({ searchParams: Promise.resolve({ sharedPage: "2" }) }));
  assert.match(html, /Fixture 0 end/);
  assert.doesNotMatch(html, /Fixture (1|50) end/);
  assert.match(html, /sharedPage=3#shared/);
  assert.match(html, /sharedPage=1#shared/);
});
