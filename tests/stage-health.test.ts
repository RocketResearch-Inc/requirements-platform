import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createCachedHealthProbe } from "../src/lib/preview-headers.ts";

test("slow failed probes share one request and receive a full cooldown", async () => {
  let clock = 0;
  let calls = 0;
  const probe = createCachedHealthProbe(async () => {
    calls++;
    clock += 5000;
    if (calls === 1) throw new Error("offline");
  }, 3000, () => clock);
  assert.deepEqual(await Promise.all([probe.check(), probe.check()]), ["error", "error"]);
  clock = 7999;
  assert.equal(await probe.check(), "error");
  assert.equal(calls, 1);
  clock++;
  assert.equal(await probe.check(), "ok");
  assert.equal(calls, 2);
});

const fixtureUrl = "data:text/javascript," + encodeURIComponent(`
  export const db = {};
  export const getConfig = () => ({ betaAllowedEmails: ["private@example.invalid"] });
  export const validateRuntimeReadiness = () => ({ ready: db.configReady, errors: ["internal-only"] });
  export const NextResponse = Response;
`);
const { db } = await import(fixtureUrl);
const schema = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");

for (const [name, result, configReady, expected] of [
  ["complete", [{ ready: true }], true, 200],
  ["missing capability", [{ ready: false }], true, 503],
  ["empty result", [], true, 503],
  ["query failed", null, true, 503],
  ["invalid configuration", [{ ready: true }], false, 503],
] as const) {
  test("health probe handles " + name + " without exposing settings", async () => {
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (["next/server", "@/lib/db", "@/lib/config"].includes(specifier)) return { url: fixtureUrl, shortCircuit: true };
        if (specifier === "@/lib/preview-headers") return { url: new URL("../src/lib/preview-headers.ts", import.meta.url).href, shortCircuit: true };
        return next(specifier, context);
      },
    });
    try {
      let query = "";
      db.configReady = configReady;
      db.$queryRaw = async (parts: TemplateStringsArray) => {
        query = parts.join("");
        if (!result) throw new Error("internal-only");
        return result;
      };
      const route = await import("../src/app/api/health/route.ts?" + encodeURIComponent(name));
      const response = await route.GET();
      assert.equal(response.status, expected);
      assert.match(response.headers.get("Cache-Control"), /private, no-store/);
      assert.doesNotMatch(await response.text(), /internal-only|private@example|readiness|Provider/);
      for (const model of schema.matchAll(/^model (\w+) /gm)) assert.ok(query.includes("'" + model[1] + "'"));
      assert.match(query, /reqcore_check_write_rate_limit/);
      assert.match(query, /has_column_privilege\('"ModerationNotice"', 'reportId', 'INSERT'\)/);
      assert.match(query, /has_column_privilege\('"ModerationNotice"', 'acceptedAt', 'UPDATE'\)/);
      for (const column of ["attempts", "availableAt"]) {
        for (const action of ["SELECT", "UPDATE"]) {
          assert.ok(query.includes(`has_column_privilege('"ModerationNotice"', '${column}', '${action}')`));
        }
      }
      assert.ok(query.includes(`has_any_column_privilege('"PendingProjectInvite"', 'UPDATE')`));
      assert.match(query, /NOT atthasdef/);
    } finally {
      hooks.deregister();
    }
  });
}

test("a stalled health check fails closed without piling up queries or accepting a late success", async () => {
  let calls = 0;
  let release!: () => void;
  let clock = 0;
  const stalled = new Promise<void>(resolve => { release = resolve; });
  const probe = createCachedHealthProbe(async () => {
    if (++calls === 1) await stalled;
  }, 3000, () => clock, 10);
  assert.deepEqual(await Promise.all([probe.check(), probe.check()]), ["error", "error"]);
  clock += 5000;
  assert.equal(await probe.check(), "error");
  assert.equal(calls, 1);
  release();
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(await probe.check(), "error");
  clock += 3001;
  assert.equal(await probe.check(), "ok");
  assert.equal(calls, 2);
});
