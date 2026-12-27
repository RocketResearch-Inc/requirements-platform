import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import { loadConfig } from "../src/lib/config.ts";
import { parseFeedQuery } from "../src/lib/feed-query.ts";
import { selectFeedIds } from "../src/lib/feed-selection.ts";
import { updateMemberProfile, validateProfileInput } from "../src/lib/profile-service.ts";
import { readBoundedJsonBody } from "../src/lib/request-body.ts";
import type { EntitlementUser } from "../src/lib/entitlements.ts";

const now = new Date("2026-12-26T00:00:00Z");
const member: EntitlementUser = {
  id: "u-member",
  email: "member@example.com",
  emailVerified: now,
  role: "USER",
  accountTier: "FREE",
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: false,
};

describe("bounded JSON body reader", () => {
  it("parses valid JSON and rejects malformed or oversized payloads (Content-Length and chunked)", async () => {
    const ok = await readBoundedJsonBody(
      new Request("https://app.example.invalid/api/test", {
        method: "POST",
        body: JSON.stringify({ hello: "world" }),
      }),
    );
    assert.deepEqual(ok, { ok: true, value: { hello: "world" } });

    const bad = await readBoundedJsonBody(
      new Request("https://app.example.invalid/api/test", { method: "POST", body: "{not-json" }),
    );
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.status, 400);

    const declaredBig = await readBoundedJsonBody(
      new Request("https://app.example.invalid/api/test", {
        method: "POST",
        headers: { "content-length": "999999" },
        body: "{}",
      }),
      { maxBytes: 1024 },
    );
    assert.equal(declaredBig.ok, false);
    if (!declaredBig.ok) assert.equal(declaredBig.status, 413);

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("a".repeat(600)));
        controller.enqueue(new TextEncoder().encode("b".repeat(600)));
        controller.close();
      },
    });
    const chunkedBig = await readBoundedJsonBody(
      new Request("https://app.example.invalid/api/test", { method: "POST", body: stream, duplex: "half" } as RequestInit),
      { maxBytes: 1024 },
    );
    assert.equal(chunkedBig.ok, false);
    if (!chunkedBig.ok) assert.equal(chunkedBig.status, 413);
  });
});

describe("member profile handle service", () => {
  it("validates handles, blocks reserved names, and maps duplicate username races to 409", async () => {
    assert.equal(validateProfileInput({ username: "@Alex_Dev" }).ok, true);
    assert.equal(validateProfileInput({ username: "admin" }).ok, false);
    assert.equal(validateProfileInput({ username: "a" }).ok, false);
    assert.equal(validateProfileInput({ username: "has space" }).ok, false);
    assert.equal(validateProfileInput({}).ok, false);

    const unauth = await updateMemberProfile({
      user: null,
      rawBody: { username: "alex-dev" },
      repo: { async updateProfile() { throw new Error("unexpected"); } },
    });
    assert.equal(unauth.ok, false);
    if (!unauth.ok) assert.equal(unauth.statusCode, 401);

    const conflict = await updateMemberProfile({
      user: member,
      rawBody: { username: "taken-handle" },
      repo: {
        async updateProfile() {
          throw Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
        },
      },
    });
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.statusCode, 409);

    const updated = await updateMemberProfile({
      user: member,
      rawBody: { username: "@Builder_42", name: "Alex", bio: "Specs & tools" },
      repo: {
        async updateProfile(_userId, data) {
          return {
            username: data.username ?? null,
            name: data.name ?? null,
            bio: data.bio ?? null,
          };
        },
      },
    });
    assert.equal(updated.ok, true);
    if (updated.ok) {
      assert.deepEqual(updated.profile, {
        username: "builder_42",
        name: "Alex",
        bio: "Specs & tools",
      });
    }
  });
});

describe("feed search pushdown, security headers & static UI hygiene", () => {
  it("pushes text query predicates into Prisma where clauses during feed selection", async () => {
    let seenWhere: Record<string, unknown> | undefined;
    await selectFeedIds(parseFeedQuery({ q: "transit", sort: "trending" }), now, async (args) => {
      seenWhere = args.where as Record<string, unknown>;
      return [];
    });
    assert.ok(Array.isArray(seenWhere?.OR));
    assert.equal((seenWhere?.OR as unknown[]).length, 3);
  });

  it("includes favicon, error/404 boundaries, focus trap, CSP/HSTS/Permissions-Policy, and scoped mobile nav CSS", () => {
    assert.equal(existsSync("src/app/icon.svg"), true);
    assert.equal(existsSync("src/app/not-found.tsx"), true);
    assert.equal(existsSync("src/app/error.tsx"), true);

    const proxy = readFileSync("src/proxy.ts", "utf8");
    assert.match(proxy, /Permissions-Policy/);
    assert.match(proxy, /Strict-Transport-Security/);
    assert.match(proxy, /Content-Security-Policy/);

    const css = readFileSync("src/app/design-preview.css", "utf8");
    assert.doesNotMatch(css, /\[data-look\] header nav > div \{ width: 100%; \}/);
    assert.match(css, /\[data-look\] header nav > \.header-account-actions \{ width: 100%; \}/);

    const modal = readFileSync("src/components/ComposerModal.tsx", "utf8");
    assert.match(modal, /event\.key === "Tab"/);
  });
});

describe("project cancel & atomic star route guards", () => {
  it("rejects unauthenticated requests before hitting Postgres and cancels author projects safely", async () => {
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
          return { url: new URL("../src/lib/" + specifier.slice(6) + ".ts", import.meta.url).href, shortCircuit: true };
        }
        return next(specifier, context);
      },
    });
    const cancelRoute = await import("../src/app/api/projects/[slug]/cancel/route.ts");
    const starRoute = await import("../src/app/api/projects/[slug]/star/route.ts");
    hooks.deregister();

    fixture.config = loadConfig({ PLATFORM_MODE: "hosted", APP_URL: "https://app.example.invalid", BILLING_PROVIDER: "disabled" });
    fixture.user = null;
    db.project = { findUnique: async () => assert.fail("unauthenticated DB query") };
    const ctx = { params: Promise.resolve({ slug: "demo" }) };

    assert.equal((await cancelRoute.POST(new Request("https://app.example.invalid/api/projects/demo/cancel", { method: "POST" }), ctx)).status, 401);
    assert.equal((await starRoute.POST(new Request("https://app.example.invalid/api/projects/demo/star", { method: "POST" }), ctx)).status, 401);

    // Author cancels OPEN project without funded bounty
    fixture.user = member;
    let updatedData: Record<string, unknown> | null = null;
    db.project = {
      findUnique: async () => ({
        id: "p1",
        slug: "demo",
        authorId: member.id,
        visibility: "PUBLIC",
        status: "OPEN",
        bounty: null,
        invites: [],
      }),
    };
    db.$transaction = async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $queryRaw: async () => [{ id: "p1" }],
        project: {
          findUnique: async () => ({ status: "OPEN", bounty: null }),
          update: async ({ data }: { data: Record<string, unknown> }) => {
            updatedData = data;
            return { id: "p1", slug: "demo", status: "CANCELLED" };
          },
        },
      });
    const cancelRes = await cancelRoute.POST(
      new Request("https://app.example.invalid/api/projects/demo/cancel", { method: "POST" }),
      ctx,
    );
    assert.equal(cancelRes.status, 200);
    assert.deepEqual(updatedData, { status: "CANCELLED", featuredUntil: null });
  });
});

describe("Wave 5 SEO, sitemap, favicon, OG card, and feed stats polish", () => {
  it("emits canonical URL, OG image, summary_large_image card, favicon.ico, sitemap, and Solutions stat", async () => {
    const { buildSiteMetadata } = await import("../src/lib/account-summary.ts");
    const meta = buildSiteMetadata({
      appName: "GetReqs",
      platformMode: "hosted",
      appUrl: "https://getreqs.io",
    });
    assert.equal(meta.metadataBase?.toString(), "https://getreqs.io/");
    assert.equal(meta.alternates, undefined);
    assert.equal(meta.openGraph.images[0]?.url, "https://getreqs.io/og-card.png");
    assert.equal(meta.openGraph.images[0]?.width, 1200);
    assert.equal(meta.openGraph.images[0]?.height, 630);
    assert.equal(meta.twitter.card, "summary_large_image");
    assert.deepEqual(meta.twitter.images, ["https://getreqs.io/og-card.png"]);

    const homePageSrc = readFileSync(new URL("../src/app/page.tsx", import.meta.url), "utf8");
    assert.match(homePageSrc, /canonical:\s*"\/"/);
    const projectPageSrc = readFileSync(new URL("../src/app/projects/[slug]/page.tsx", import.meta.url), "utf8");
    assert.match(projectPageSrc, /isIndexablePublic/);
    assert.match(projectPageSrc, /alternates:\s*\{\s*canonical:/);

    const fav = readFileSync(new URL("../public/favicon.ico", import.meta.url));
    assert.equal(fav[0], 0);
    assert.equal(fav[2], 1);
    const og = readFileSync(new URL("../public/og-card.png", import.meta.url));
    assert.equal(og.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");

    const robotsSrc = readFileSync(new URL("../src/app/robots.ts", import.meta.url), "utf8");
    assert.match(robotsSrc, /sitemap\.xml/);
    const sitemapSrc = readFileSync(new URL("../src/app/sitemap.ts", import.meta.url), "utf8");
    assert.match(sitemapSrc, /publicFeedWhere/);
    const explorePageSrc = readFileSync(new URL("../src/app/explore/page.tsx", import.meta.url), "utf8");
    assert.match(explorePageSrc, /generateMetadata/);
    const exploreFeedSrc = readFileSync(new URL("../src/components/ExploreFeed.tsx", import.meta.url), "utf8");
    assert.match(exploreFeedSrc, /showRewardsStat/);
    assert.match(exploreFeedSrc, /<dt>Solutions<\/dt>/);
  });
});
