import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

test("SQL and invitation launchers require every reviewed migration in order", () => {
  const files = new URL("../scripts/", import.meta.url);
  const folders = readdirSync(new URL("../prisma/migrations/", import.meta.url), {withFileTypes:true})
    .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
  const script = readFileSync(new URL("qualify-local-postgres.mjs", files), "utf8");
  const block = script.match(/const requiredMigrations = \[([^\]]*)\];/);
  assert.ok(block);
  const reviewed = Array.from(block[1].matchAll(/"(\d{14}_[a-z0-9_]+)"/g), m=>m[1]);
  assert.equal(folders.length, 16);
  assert.equal(folders.at(-1), "20261228215000_builder_claims_and_acceptance_checks");
  assert.deepEqual(reviewed, folders);
  assert.match(script,/assert\.deepEqual\(migrations, requiredMigrations,/);
  assert.match(readFileSync(new URL("qualify-invitations.mjs", files), "utf8"),
    /import \{ withLocalPostgres \} from "\.\/qualify-local-postgres\.mjs"/);
});
