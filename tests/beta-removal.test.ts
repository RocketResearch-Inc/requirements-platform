import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const migration = readFileSync(
  new URL("../prisma/migrations/20261221040000_beta_removal/migration.sql", import.meta.url),
  "utf8",
);

test("beta removal tracks the request, effective revocation record, and 30-day deletion deadline", () => {
  assert.match(migration, /"userId" TEXT NOT NULL/);
  assert.match(migration, /PRIMARY KEY \("userId"\)/);
  assert.match(migration, /REFERENCES "User"\("id"\)\s+ON DELETE CASCADE/);
  assert.match(migration, /"requestedAt" TIMESTAMPTZ\(3\) NOT NULL/);
  assert.match(migration, /"revokedAt" TIMESTAMPTZ\(3\) NOT NULL DEFAULT CURRENT_TIMESTAMP/);
  assert.match(migration, /CREATE VIEW "BetaRemovalDeletionDue" AS\s+SELECT "userId", "requestedAt", "revokedAt",\s+"requestedAt" \+ INTERVAL '720 hours' AS "deleteDueAt"/);
  assert.deepEqual([...migration.matchAll(/\bDELETE FROM\s+("[^"]+")/gi)].map((match) => match[1]), ['"Session"']);
});

test("beta removal and session creation share a transaction lock before changing or checking sessions", () => {
  assert.match(migration, /current_setting\('transaction_isolation'\) <> 'read committed'/);
  assert.match(migration, /pg_advisory_xact_lock\(hashtext\('reqcore\.beta-removal\.v1'\), hashtext\(p_user_id\)\)/);
  assert.match(migration, /PERFORM reqcore_lock_beta_removal\(NEW\."userId"\);\s+DELETE FROM "Session" WHERE "userId" = NEW\."userId";/);
  assert.match(migration, /PERFORM reqcore_lock_beta_removal\(NEW\."userId"\);\s+IF EXISTS \(SELECT 1 FROM "BetaRemoval" WHERE "userId" = NEW\."userId"\)/);
  assert.match(migration, /BEFORE INSERT ON "BetaRemoval"\s+FOR EACH ROW EXECUTE FUNCTION reqcore_revoke_beta_sessions\(\)/);
  assert.match(migration, /BEFORE INSERT ON "Session"\s+FOR EACH ROW EXECUTE FUNCTION reqcore_block_removed_beta_sessions\(\)/);
  assert.match(migration, /BEFORE UPDATE OF "userId" ON "Session"\s+FOR EACH ROW WHEN \(OLD\."userId" IS DISTINCT FROM NEW\."userId"\)\s+EXECUTE FUNCTION reqcore_block_removed_beta_sessions\(\)/);
});
