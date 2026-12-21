import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { loadConfig } from "../src/lib/config.ts";

// Run the route exports with in-memory dependencies. No Next server or Prisma client.
const fixtureUrl = "data:text/javascript," + encodeURIComponent(`
  export const fixture = {};
  export const db = {};
  export const getCurrentEntitlementUser = async () => fixture.user;
  export const getConfig = () => fixture.config;
  export const NextResponse = Response;
`);
const { fixture, db } = await import(fixtureUrl);
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (["next/server", "@/lib/auth", "@/lib/db", "@/lib/config"].includes(specifier)) {
      return { url: fixtureUrl, shortCircuit: true };
    }
    if (specifier.startsWith("@/lib/")) {
      return { url: new URL("../src/lib/" + specifier.slice(6) + ".ts", import.meta.url).href, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const solutions = await import("../src/app/api/projects/[slug]/solutions/route.ts");
const pledges = await import("../src/app/api/projects/[slug]/pledges/route.ts");
const invites = await import("../src/app/api/projects/[slug]/invites/route.ts");
hooks.deregister();

const owner = { id: "owner", email: "owner@example.org", emailVerified: new Date(), role: "USER" };
fixture.config = loadConfig({ REQCORE_ACCESS_MODE: "restricted-beta", BETA_ALLOWED_EMAILS: owner.email });
const legacy = { token: "synthetic-link", id: "legacy", email: null };
db.project = { findUnique: async () => ({
  id: "test", slug: "test", status: "OPEN", authorId: owner.id,
  visibility: "PRIVATE", requirements: [], invites: [legacy],
}) };
db.projectInvite = { findMany: async () => [legacy] };
db.solution = db.servicePledge = { findMany: async () => [] };
const context = { params: Promise.resolve({ slug: "test" }) };

for (const [resource, route] of Object.entries({ solutions, pledges, invites })) {
  test(resource + " GET protects private content on success and denial", async () => {
    for (const user of [null, owner]) {
      fixture.user = user;
      const request = new Request("https://example.invalid/api/projects/test/" + resource + "?invite=synthetic-link");
      const response = await route.GET(request, context);
      if (user) assert.equal(response.status, 200);
      else assert.ok([401, 404].includes(response.status));
      assert.match(response.headers.get("Cache-Control") ?? "", /private, no-store/);
      assert.equal(response.headers.get("Vary"), "Cookie");
      assert.doesNotMatch(await response.text(), /synthetic-link/);
    }
  });
}
