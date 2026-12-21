import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { loadConfig } from "../src/lib/config.ts";
import { buildSiteMetadata } from "../src/lib/account-summary.ts";
import { site } from "../src/lib/site.ts";

test("the standalone site has safe upload defaults and configurable metadata", () => {
  const config = loadConfig({ APP_NAME: "Example", BILLING_PROVIDER: "disabled" });
  assert.equal(config.imageUploadsEnabled, false);
  assert.equal(config.liveBillingEnabled, false);
  assert.equal(buildSiteMetadata(config).title, "Example — " + site.headline);
  const proxy = readFileSync("src/proxy.ts", "utf8");
  for (const path of ["/", "/explore"]) assert.ok(proxy.includes('path === "' + path + '"'));
  assert.ok(proxy.includes("private, no-store"));
});

test("fresh install defines both SQL functions called by the platform", () => {
  const root = "prisma/migrations";
  const sql = readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory())
    .map(d => readFileSync(root + "/" + d.name + "/migration.sql", "utf8")).join("\n");
  for (const [name, file] of [["reqcore_check_write_rate_limit", "shared-write-rate-limit"],
    ["reqcore_claim_moderation_notices", "moderation-notices"]]) {
    assert.ok(sql.includes("CREATE FUNCTION " + name + "("));
    for (const path of ["src/lib/" + file + ".ts", "src/app/api/health/route.ts"]) {
      assert.ok(readFileSync(path, "utf8").includes(name + "("));
    }
  }
});
