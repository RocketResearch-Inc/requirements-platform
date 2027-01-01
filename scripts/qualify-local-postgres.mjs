#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFile, readdir, realpath, stat, lstat, mkdir, mkdtemp } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const uid = process.getuid?.();
const role = "qualification";
const socketPort = "5432"; // Unix socket suffix. TCP listeners are disabled.
const migrationRoot = fileURLToPath(new URL("../prisma/migrations/", import.meta.url));
const requiredMigrations = [
  "20261219202600_init",
  "20261220025000_service_pledges_and_stars",
  "20261220043500_project_images",
  "20261220234000_webhook_ledger_and_abuse_reports",
  "20261221001000_subscription_watermark_and_moderation_audit",
  "20261221010000_pro_membership_and_feed_preferences",
  "20261221020000_require_explicit_subscription_plan",
  "20261221030000_shared_write_rate_limits",
  "20261221040000_beta_removal",
  "20261221050000_beta_enrollment",
  "20261221060000_moderation_notices",
  "20261221170000_pending_invitations",
  "20261221223000_recipient_lifecycle",
  "20261224120000_image_quarantine",
  "20261228130000_project_comments",
  "20261228215000_builder_claims_and_acceptance_checks",
  "20261231020000_project_alternatives",
  "20270101010000_ai_discovery_credit_topups",
];

function launch(binary, args, cwd, onStderr) {
  const child = spawn(binary, args, {
    cwd,
    env: {
      HOME: cwd,
      LANG: "C",
      LC_ALL: "C",
      PATH: "/usr/bin:/bin",
      PGPASSFILE: join(cwd, "unused-pgpass"),
      TMPDIR: cwd,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const completion = new Promise((resolve) => {
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  child.stdin.on("error", () => {});
  if (onStderr) child.stderr.on("data", onStderr);
  else child.stderr.resume();
  return { child, completion };
}

async function command(binary, args, cwd, onStderr) {
  const { child, completion } = launch(binary, args, cwd, onStderr);
  child.stdout.resume();
  child.stdin.end();
  return (await completion) === 0;
}

function session(psql, root, socket) {
  let sqlState = "";
  const { child, completion } = launch(psql, [
    "-X", "-w", "-qAt", "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose",
    "-h", socket, "-p", socketPort, "-U", role, "-d", "postgres",
  ], root, chunk => {
    // Do not copy a query, input data or server message to the terminal.
    const code = /(?:ERROR|FATAL|PANIC):\s+([A-Z0-9]{5}):/.exec(chunk.toString());
    if (code) sqlState = " SQLSTATE " + code[1];
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let sequence = 0;
  let pending = false;

  return {
    async run(sql) {
      assert(!pending, "A command is already active on this session");
      pending = true;
      const marker = `qualification_done_${++sequence}`;
      let onLine;
      const result = new Promise((resolve) => {
        const output = [];
        onLine = (line) => {
          if (line === marker) resolve(output);
          else output.push(line);
        };
        lines.on("line", onLine);
      });
      child.stdin.write(`${sql}\nSELECT '${marker}';\n`);
      try {
        return await Promise.race([
          result,
          completion.then(() => { throw new Error("psql command failed" + sqlState); }),
        ]);
      } finally {
        pending = false;
        lines.off("line", onLine);
      }
    },
    async close() {
      child.stdin.end();
      await completion;
      lines.close();
    },
  };
}

async function assertPrivateDirectory(path) {
  const metadata = await lstat(path);
  assert(metadata.isDirectory() && metadata.uid === uid && (metadata.mode & 0o777) === 0o700);
  assert.equal(await realpath(path), path);
}

async function assertCluster(root, data, socket) {
  assert.match(root, /^\/(?:private\/)?tmp\/grpg-[a-zA-Z0-9]{6}$/);
  await assertPrivateDirectory(root);
  await assertPrivateDirectory(data);
  await assertPrivateDirectory(socket);
  assert.equal(data, join(root, "data"));
  assert.equal(socket, join(root, "socket"));
  const version = await lstat(join(data, "PG_VERSION"));
  assert(version.isFile() && version.uid === uid, "Expected a test-owned PostgreSQL data directory");
}

async function assertBlocked(holder, contenderPid) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const result = await holder.run(`SELECT pg_backend_pid() = ANY(pg_blocking_pids(${contenderPid}));`);
    if (result[0] === "t") return;
    await delay(30);
  }
  throw new Error("The second transaction did not block on the first transaction");
}

async function race(first, second, firstSql, secondSql, { commitContender = false } = {}) {
  const [pid] = await second.run("SELECT pg_backend_pid();");
  assert.match(pid, /^\d+$/);
  const winner = await first.run(`BEGIN ISOLATION LEVEL READ COMMITTED;\n${firstSql}`);
  const contender = second.run(`BEGIN ISOLATION LEVEL READ COMMITTED;\n${secondSql}`);
  // A contender may fail before we finish observing its lock.
  void contender.catch(() => {});
  try {
    await assertBlocked(first, pid);
    await first.run("COMMIT;");
  } catch (error) {
    await first.run("ROLLBACK;").catch(() => {});
    await contender.catch(() => {});
    throw error;
  }
  const loser = await contender;
  await second.run(commitContender ? "COMMIT;" : "ROLLBACK;");
  return [winner, loser];
}

function accept(solution, rejectOthers) {
  // Mirror the project-first lock order and stop before a losing proposal can be changed.
  return `
    SELECT id FROM "Project" WHERE id = 'accept' AND status IN ('OPEN', 'EVALUATING') FOR NO KEY UPDATE;
    UPDATE "Solution" SET "status" = 'ACCEPTED'
    WHERE EXISTS (SELECT 1 FROM "Project" WHERE id = 'accept' AND status IN ('OPEN', 'EVALUATING'))
      AND id = '${solution}' AND "projectId" = 'accept' AND "status" <> 'WITHDRAWN';
    WITH claimed AS (
      UPDATE "Project" SET "status" = 'ACCEPTED', "acceptedSolutionId" = '${solution}', "featuredUntil" = NULL
      WHERE id = 'accept' AND "status" IN ('OPEN', 'EVALUATING') AND "acceptedSolutionId" IS NULL
      RETURNING id
    ) SELECT count(*) FROM claimed;
    ${rejectOthers ? `UPDATE "Solution" SET "status" = 'REJECTED'
      WHERE "projectId" = 'accept' AND id <> '${solution}'
      AND "status" IN ('SUBMITTED', 'SHORTLISTED', 'CHANGES_REQUESTED');` : ""}
  `;
}

function saveFilter(id) {
  return `
    SELECT id FROM "User" WHERE id = 'member' FOR NO KEY UPDATE;
    WITH saved AS (
      INSERT INTO "SavedFilter" (id, "userId", name, "updatedAt")
      SELECT '${id}', 'member', '${id}', now()
      WHERE (SELECT count(*) FROM "SavedFilter" WHERE "userId" = 'member') < 20
      RETURNING id
    ) SELECT count(*) FROM saved;
  `;
}

function feature(id) {
  return `
    SELECT id FROM "User" WHERE id = 'member' FOR NO KEY UPDATE;
    WITH featured AS (
      UPDATE "Project" SET "featuredUntil" = now() + interval '7 days'
      WHERE id = '${id}' AND "authorId" = 'member' AND visibility = 'PUBLIC'
      AND status IN ('OPEN', 'EVALUATING')
      AND NOT EXISTS (
        SELECT FROM "Project" WHERE "authorId" = 'member' AND id <> '${id}'
        AND visibility = 'PUBLIC' AND status IN ('OPEN', 'EVALUATING') AND "featuredUntil" > now()
      )
      RETURNING id
    ) SELECT count(*) FROM featured;
  `;
}

function checkRateLimit(bucket, key, maxKeys = 2) {
  return `
    SELECT allowed, saturated, remaining, reset_at_ms > now_ms
    FROM reqcore_check_write_rate_limit('${bucket}', repeat('${key}', 64), 1, 60000, ${maxKeys});
  `;
}

async function qualifyRateLimit(first, second) {
  const sameKey = checkRateLimit("same-key", "a");
  assert.deepEqual(await race(first, second, sameKey, sameKey), [
    ["t|f|0|t"], ["f|f|0|t"],
  ]);
  assert.deepEqual(await first.run(`
    SELECT cardinality("hitsMs") FROM "WriteRateLimitCounter" WHERE bucket = 'same-key';
  `), ["1"]);
  console.log("PASS concurrent write rate limit on one key");

  const secondKey = checkRateLimit("key-cap", "b", 1);
  assert.deepEqual(await race(first, second, checkRateLimit("key-cap", "a", 1), secondKey), [
    ["t|f|0|t"], ["f|t|0|t"],
  ]);
  assert.deepEqual(await first.run(`
    UPDATE "WriteRateLimitCounter" SET "expiresAtMs" = 0 WHERE bucket = 'key-cap';
    ${secondKey}
    SELECT "keyHash" = repeat('b', 64) FROM "WriteRateLimitCounter" WHERE bucket = 'key-cap';
    SELECT count(*) FROM "WriteRateLimitCounter" WHERE bucket = 'same-key';
  `), ["t|f|0|t", "t", "1"]);
  console.log("PASS concurrent write rate limit key cap and expired counter replacement");
}

function createSession(userId, id) {
  return `
    INSERT INTO "Session" (id, "sessionToken", "userId", expires)
    VALUES ('${id}', '${id}', '${userId}', now() + interval '7 days');
  `;
}

function removeBetaUser(userId) {
  return `
    INSERT INTO "BetaRemoval" ("userId", "requestedAt")
    VALUES ('${userId}', TIMESTAMPTZ '2027-03-13 12:00:00-05');
    SELECT count(*) FROM "Session" WHERE "userId" = '${userId}';
  `;
}

function assertRemovedSessionRejected(sql) {
  return `
    DO $qualification$
    BEGIN
      ${sql}
      RAISE EXCEPTION 'Removed beta user was allowed a session';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM IS DISTINCT FROM 'Session unavailable' THEN RAISE; END IF;
    END;
    $qualification$;
  `;
}

async function qualifyBetaRemoval(first, second) {
  await first.run(`
    INSERT INTO "User" (id, email, "updatedAt")
    SELECT id, id || '@example.invalid', now()
    FROM (VALUES ('beta-remove-first'), ('beta-session-first'), ('beta-unaffected')) AS ids(id);
    ${createSession("beta-remove-first", "beta-existing")}
    ${createSession("beta-unaffected", "beta-unaffected-session")}
  `);
  assert.deepEqual(await race(
    first, second,
    removeBetaUser("beta-remove-first"),
    assertRemovedSessionRejected(createSession("beta-remove-first", "beta-rejected")),
  ), [["0"], []]);
  console.log("PASS beta removal immediately revokes sessions and blocks concurrent session creation");

  assert.deepEqual(await race(
    first, second,
    createSession("beta-session-first", "beta-created"),
    removeBetaUser("beta-session-first"),
    { commitContender: true },
  ), [[], ["0"]]);
  console.log("PASS beta removal revokes a session committed while removal waited");

  assert.deepEqual(await first.run(`
    SET TIME ZONE 'America/New_York';
    ${assertRemovedSessionRejected(`
      UPDATE "Session" SET "userId" = 'beta-remove-first' WHERE id = 'beta-unaffected-session';
    `)}
    SELECT id, "userId" FROM "Session" WHERE id LIKE 'beta-%' ORDER BY id;
    SELECT "userId", "revokedAt" IS NOT NULL,
      "deleteDueAt" = TIMESTAMPTZ '2027-04-12 13:00:00-04'
    FROM "BetaRemovalDeletionDue" WHERE "userId" LIKE 'beta-%' ORDER BY "userId";
    RESET TIME ZONE;
  `), [
    "beta-unaffected-session|beta-unaffected",
    "beta-remove-first|t|t",
    "beta-session-first|t|t",
  ]);
  console.log("PASS beta session reassignment rejection and 720-hour deletion deadlines");
}

async function qualifyModerationNotices(first, second) {
  const insert = (id) => `
    INSERT INTO "AbuseReport" (id, "reporterId", "targetType", "targetId", reason, details, "updatedAt")
    VALUES ('${id}', 'member', 'COMMENT', '${id}', 'SPAM', 'Synthetic report', now());`;
  const a = "00000000-0000-4000-8000-000000000001";
  const b = "00000000-0000-4000-8000-000000000002";
  const claim = id => `SELECT reqcore_claim_moderation_notices('${id}');`;
  const ack = id => `UPDATE "ModerationNotice" SET "acceptedAt" = now(), "leaseId" = NULL
    WHERE "leaseId" = '${id}' AND "acceptedAt" IS NULL RETURNING "reportId";`;
  assert.deepEqual(await first.run(`
    BEGIN;
    ${insert("rolled-back")}
    SELECT count(*) FROM "ModerationNotice";
    ROLLBACK;
    SELECT count(*) FROM "ModerationNotice";
    ${insert("pending")}
    ${insert("closed")}
    UPDATE "AbuseReport" SET status = 'ACTION_TAKEN' WHERE id = 'closed';
    BEGIN;
    ${claim(a)}
  `), ["1", "0", "1"]);
  try {
    assert.deepEqual(await second.run(`SET statement_timeout = '2s'; ${claim(b)} RESET statement_timeout;`), ["0"]);
  } finally {
    await first.run("COMMIT;");
  }
  assert.deepEqual(await second.run(`
    ${claim(b)}
    UPDATE "ModerationNotice" SET "availableAt" = now() - interval '1 second';
    ${claim(b)}
    ${ack(a)}
    ${ack(b)}
    ${claim(a)}
    SELECT "reportId", attempts, "acceptedAt" IS NOT NULL FROM "ModerationNotice" ORDER BY "reportId";
  `), ["0", "1", "pending", "0", "closed|0|f", "pending|2|t"]);
  console.log("PASS moderation rollback, concurrent claims, closed flags, retries and receipt fencing");
}

async function qualify(first, second) {
  await first.run(`
    INSERT INTO "User" (id, email, "updatedAt")
    VALUES ('member', 'member@example.invalid', now()), ('solver', 'solver@example.invalid', now());
    INSERT INTO "Project" (id, slug, "authorId", title, description, deliverable, "updatedAt")
    SELECT id, id, 'member', id, id, id, now() FROM (VALUES ('accept'), ('feature-a'), ('feature-b')) AS ids(id);
    UPDATE "Project" SET "featuredUntil" = now() + interval '7 days' WHERE id = 'accept';
    INSERT INTO "Solution" (id, "projectId", "authorId", summary, "updatedAt")
    VALUES ('solution-a', 'accept', 'solver', 'A', now()), ('solution-b', 'accept', 'solver', 'B', now());
    INSERT INTO "SavedFilter" (id, "userId", name, "updatedAt")
    SELECT 'seed-' || n, 'member', 'seed-' || n, now() FROM generate_series(1, 19) AS n;

    DO $qualification$
    DECLARE
      omitted_column text;
    BEGIN
      INSERT INTO "Subscription" (id, "userId", provider, "updatedAt")
      VALUES ('missing-plan', 'member', 'MOCK', now());
      RAISE EXCEPTION 'Subscription plan was accepted without an explicit value';
    EXCEPTION WHEN not_null_violation THEN
      GET STACKED DIAGNOSTICS omitted_column = COLUMN_NAME;
      IF omitted_column IS DISTINCT FROM 'plan' THEN RAISE; END IF;
    END;
    $qualification$;
    INSERT INTO "Subscription" (id, "userId", provider, plan, "updatedAt")
    VALUES ('explicit-plan', 'member', 'MOCK', 'PRO', now());
  `);
  console.log("PASS explicit subscription plan requirement");

  assert.deepEqual(await race(first, second, accept("solution-a", true), accept("solution-b", false)), [["accept", "1"], ["0"]]);
  assert.deepEqual(await first.run(`
    SELECT status, "acceptedSolutionId", "featuredUntil" IS NULL FROM "Project" WHERE id = 'accept';
    SELECT id, status FROM "Solution" WHERE "projectId" = 'accept' ORDER BY id;
  `), ["ACCEPTED|solution-a|t", "solution-a|ACCEPTED", "solution-b|REJECTED"]);
  console.log("PASS concurrent solution acceptance and loser rollback");

  assert.deepEqual(await race(first, second, saveFilter("filter-a"), saveFilter("filter-b")), [
    ["member", "1"], ["member", "0"],
  ]);
  assert.deepEqual(await first.run(`SELECT count(*) FROM "SavedFilter" WHERE "userId" = 'member';`), ["20"]);
  console.log("PASS concurrent saved filter cap");

  assert.deepEqual(await race(first, second, feature("feature-a"), feature("feature-b")), [
    ["member", "1"], ["member", "0"],
  ]);
  assert.deepEqual(await first.run(`
    SELECT id FROM "Project" WHERE "authorId" = 'member' AND "featuredUntil" > now();
  `), ["feature-a"]);
  console.log("PASS concurrent featured project slot");

  await first.run(`
    INSERT INTO "Project" (id, slug, "authorId", title, description, deliverable, "updatedAt")
      VALUES ('voting','voting','member','test','test','test',now());
    INSERT INTO "User" (id,email,"updatedAt") VALUES ('enrolling','new@example.invalid',now());
  `);
  const ballot = (id) => `
    SELECT id FROM "Project" WHERE id='voting' FOR NO KEY UPDATE;
    INSERT INTO "ProjectVote" ("projectId","userId")
      SELECT id,'${id}' FROM "Project" WHERE id='voting' AND visibility='PUBLIC' AND status='OPEN';
    UPDATE "Project" SET "voteCount"=(SELECT count(*) FROM "ProjectVote" WHERE "projectId"='voting')
      WHERE id='voting' RETURNING "voteCount";
  `;
  assert.deepEqual(await race(first, second, ballot("member"), ballot("solver"), { commitContender: true }),
    [["voting","1"],["voting","2"]]);
  assert.deepEqual(await race(first, second,
    `UPDATE "Project" SET visibility='PRIVATE' WHERE id='voting';`, ballot("enrolling")),
    [[],["voting","2"]]);
  assert.deepEqual(await race(first, second, removeBetaUser("enrolling"), `
    SELECT 1 FROM reqcore_lock_beta_removal('enrolling');
    INSERT INTO "BetaEnrollment" ("userId","rulesVersion")
      SELECT 'enrolling','test' WHERE NOT EXISTS (SELECT 1 FROM "BetaRemoval" WHERE "userId"='enrolling');
    SELECT count(*) FROM "BetaEnrollment" WHERE "userId"='enrolling';
  `, { commitContender: true }), [["0"], ["1", "0"]]);
  console.log("PASS vote serialization, privacy transition and enrollment after removal");

  // This tests the actual FK transition. The service suite separately
  // checks that the resulting null identity can no longer grant access.
  assert.deepEqual(await first.run(`
    INSERT INTO "User" (id,email,"emailVerified","updatedAt")
      VALUES ('prior-recipient','invitee@example.invalid',now(),now());
    INSERT INTO "ProjectInvite" (id,"projectId","createdById",email,"invitedUserId",token)
      VALUES ('bound','voting','member','invitee@example.invalid','prior-recipient','synthetic-invite');
    DELETE FROM "User" WHERE id='prior-recipient';
    INSERT INTO "User" (id,email,"emailVerified","updatedAt")
      VALUES ('new-recipient','invitee@example.invalid',now(),now());
    SELECT count(*) FROM "ProjectInvite" WHERE id='bound'
      AND "invitedUserId" IS NULL AND email IS NULL AND "revokedAt" IS NOT NULL;
    SELECT count(*) FROM "ProjectInvite" i JOIN "User" u
      ON i."invitedUserId"=u.id AND lower(i.email)=lower(u.email)
      WHERE i.id='bound' AND u.id='new-recipient';
  `), ["1", "0"]);
  console.log("PASS physical deletion retires and redacts the bound grant");

  const consume = `
    DELETE FROM "PendingProjectInvite" WHERE id='one-use' AND "claimUntil">clock_timestamp()
      RETURNING id;
  `;
  await first.run(`
    INSERT INTO "PendingProjectInvite" (id,"projectId","createdById","addressTag","codeHash","accessDays","claimUntil")
      VALUES ('one-use','voting','member','target','one',14,now()+interval '72 hours'),
        ('expired','voting','member','other','two',14,now()+interval '1 hour');
    UPDATE "PendingProjectInvite" SET "createdAt"=now()-interval '2 hours', "claimUntil"=now()-interval '1 hour'
      WHERE id='expired';
    DO $guard$
    BEGIN
      DELETE FROM "User" WHERE id='member';
      RAISE EXCEPTION 'Unsafe account deletion unexpectedly succeeded';
    EXCEPTION WHEN foreign_key_violation THEN
      IF SQLERRM IS DISTINCT FROM 'Account dependencies require reviewed disposition' THEN RAISE; END IF;
    END;
    $guard$;
  `);
  assert.deepEqual(await race(first, second, consume, consume, { commitContender: true }), [["one-use"], []]);
  assert.deepEqual(await first.run(consume.replace("one-use", "expired")), []);
  assert.deepEqual(await first.run(`
    INSERT INTO "ProjectInvite" (id,"projectId","createdById",email,"invitedUserId",token)
      VALUES ('lifecycle','voting','member','invitee@example.invalid','new-recipient','second-synthetic');
    INSERT INTO "Session" (id,"sessionToken","userId",expires)
      VALUES ('address-session','synthetic-address','new-recipient',now()+interval '1 day');
    INSERT INTO "BetaEnrollment" ("userId","rulesVersion") VALUES ('new-recipient','fixture');
    UPDATE "User" SET email='different@example.invalid',"emailVerified"=now() WHERE id='new-recipient';
    SELECT "emailVerified" IS NULL FROM "User" WHERE id='new-recipient';
    SELECT count(*) FROM "Session" WHERE "userId"='new-recipient';
    SELECT count(*) FROM "BetaEnrollment" WHERE "userId"='new-recipient';
    SELECT "revokedAt" IS NOT NULL FROM "ProjectInvite" WHERE id='lifecycle';
  `), ["t","0","0","t"]);
  console.log("PASS claim serialization, expiry, address change and account deletion guard");

  await qualifyRateLimit(first, second);
  // A concurrent enrollment or session transition must prevent a partial reset.
  await first.run(`BEGIN; SELECT 1 FROM reqcore_lock_beta_removal('new-recipient');`);
  try {
    assert.deepEqual(await second.run(`
      DO $guard$
      BEGIN
        UPDATE "User" SET email='race@example.invalid' WHERE id='new-recipient';
        RAISE EXCEPTION 'Unsafe concurrent address change';
      EXCEPTION WHEN serialization_failure THEN
        IF SQLERRM <> 'Identity transition busy' THEN RAISE; END IF;
      END;
      $guard$;
      SELECT email='different@example.invalid' FROM "User" WHERE id='new-recipient';
    `), ["t"]);
  } finally {
    await first.run("ROLLBACK;");
  }
  await qualifyBetaRemoval(first, second);
  await qualifyModerationNotices(first, second);
}

export async function withLocalPostgres(binaryDirectory, callback) {
  assert(typeof binaryDirectory === "string" && isAbsolute(binaryDirectory),
    "Expected an absolute PostgreSQL binary directory");
  assert(typeof callback === "function", "Expected a callback to use the disposable database");
  assert(uid !== undefined && uid !== 0, "Run under an unprivileged Unix account");
  const binaryNames = ["initdb", "pg_ctl", "postgres", "psql"];
  const binaries = Object.fromEntries(await Promise.all(binaryNames.map(async (name) => {
    const path = await realpath(join(binaryDirectory, name));
    const metadata = await stat(path);
    assert(metadata.isFile() && (metadata.mode & 0o111), `Expected executable PostgreSQL binary: ${name}`);
    return [name, path];
  })));

  const tmp = await realpath("/tmp");
  assert(["/tmp", "/private/tmp"].includes(tmp), "Unexpected /tmp location");
  const root = await mkdtemp(join(tmp, "grpg-"));
  const data = join(root, "data");
  const socket = join(root, "socket");
  await assertPrivateDirectory(root);
  await mkdir(socket, { mode: 0o700 });
  console.log(`Using disposable PostgreSQL directory ${root}`);

  const sessions = [];
  let startAttempted = false;
  let stage = "initialize test cluster";
  try {
    let initDiagnostics = "";
    const initialized = await command(binaries.initdb, [
      "-D", data, "-U", role, "--auth-local=trust", "--auth-host=reject", "--no-locale",
      "--encoding=UTF8", "--no-sync",
    ], root, (chunk) => {
      initDiagnostics = (initDiagnostics + chunk.toString()).slice(-8192);
    });
    if (!initialized) {
      if (/(shared memory|shmget|shm_open)/i.test(initDiagnostics)
        && /(operation not permitted|permission denied|eperm)/i.test(initDiagnostics)) {
        throw new Error("PostgreSQL could not allocate shared memory because the OS denied access");
      }
      throw new Error("initdb exited unsuccessfully");
    }
    await assertCluster(root, data, socket);
    stage = "start test cluster";
    startAttempted = true;
    const options = [
      "-c listen_addresses=''",
      `-c unix_socket_directories=${socket}`,
      "-c unix_socket_permissions=0700",
      `-p ${socketPort}`,
      "-c shared_buffers=16MB",
      "-c max_connections=12",
      "-c max_wal_senders=0",
      "-c max_parallel_workers=0",
      "-c jit=off",
      "-c log_min_error_statement=panic",
      "-c statement_timeout=10000",
      "-c idle_in_transaction_session_timeout=15000",
    ].join(" ");
    assert(await command(binaries.pg_ctl, [
      "-D", data, "-p", binaries.postgres, "-l", join(root, "server.log"), "-o", options, "-w", "-t", "15", "start",
    ], root));

    const first = session(binaries.psql, root, socket);
    const second = session(binaries.psql, root, socket);
    sessions.push(first, second);
    stage = "verify private test server";
    for (const connection of sessions) {
      assert.deepEqual(await connection.run(`
        SELECT current_setting('data_directory'), current_setting('unix_socket_directories'),
          current_setting('listen_addresses'), inet_server_addr() IS NULL;
      `), [`${data}|${socket}||t`]);
    }
    const migrations = (await readdir(migrationRoot, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    assert.deepEqual(migrations, requiredMigrations, "Review the complete SQL lineage");
    for (const name of requiredMigrations) {
      assert(migrations.includes(name), `Missing required migration ${name}`);
    }
    for (const migration of migrations) {
      assert.match(migration, /^\d{14}_[a-z0-9_]+$/);
      if (migration === "20261221223000_recipient_lifecycle") {
        stage = "seed a pre-upgrade pending code";
        await first.run(`
          INSERT INTO "User" (id,email,"updatedAt") VALUES ('legacy-owner','legacy@example.invalid',now());
          INSERT INTO "Project" (id,slug,"authorId",title,description,deliverable,"updatedAt")
            VALUES ('legacy-project','legacy-project','legacy-owner','legacy','test','test',now());
          INSERT INTO "PendingProjectInvite" (id,"projectId","createdById","addressTag","codeHash","accessDays","claimUntil")
            VALUES ('legacy-code','legacy-project','legacy-owner','legacy','synthetic',1,now()+interval '1 hour');
        `);
      }
      stage = `apply migration ${migration}`;
      await first.run(await readFile(join(migrationRoot, migration, "migration.sql"), "utf8"));
      console.log(`PASS ${stage}`);
    }
    stage = "verify old code retirement and reject unsafe identity maintenance";
    assert.deepEqual(await first.run(`
      SELECT "userId" IS NULL FROM "PendingInviteRecipient" WHERE "inviteId"='legacy-code';
      INSERT INTO "PendingInviteRecipient" ("inviteId","userId") VALUES ('legacy-code','legacy-owner')
        ON CONFLICT ("inviteId") DO NOTHING;
      SELECT "userId" IS NULL FROM "PendingInviteRecipient" WHERE "inviteId"='legacy-code';
      BEGIN ISOLATION LEVEL REPEATABLE READ;
      DO $guard$
      BEGIN
        UPDATE "User" SET email='changed@example.invalid' WHERE id='legacy-owner';
        RAISE EXCEPTION 'Unexpected email reset';
      EXCEPTION WHEN SQLSTATE '25000' THEN
        IF SQLERRM <> 'Identity changes require read committed isolation' THEN RAISE; END IF;
      END;
      $guard$;
      ROLLBACK;
      DELETE FROM "Project" WHERE id='legacy-project';
      DELETE FROM "User" WHERE id='legacy-owner';
      SELECT count(*) FROM "PendingInviteRecipient";
    `), ["t","t","0"]);
    console.log("PASS prior pending code retirement and isolation guard");
    stage = "run checks against the disposable database";
    return await callback({ first, second, socket, port: socketPort, role, root });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message.split("\n")[0] : "Unknown error";
    throw new Error(`${stage}: ${detail}`);
  } finally {
    await Promise.all(sessions.map((connection) => connection.close()));
    if (startAttempted) {
      await assertCluster(root, data, socket);
      const pidPath = join(data, "postmaster.pid");
      const pidFile = await lstat(pidPath).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (pidFile) {
        assert(pidFile.isFile() && pidFile.uid === uid, "Invalid test cluster PID file");
        const [pid, pidDirectory, , pidPort, pidSocket] = (await readFile(pidPath, "utf8")).split("\n");
        assert.match(pid, /^[1-9]\d*$/);
        assert.equal(pidDirectory, data);
        assert.equal(pidPort, socketPort);
        assert.equal(pidSocket, socket);
        assert(await command(binaries.pg_ctl, ["-D", data, "-m", "smart", "-w", "-t", "15", "stop"], root),
          "Smart shutdown of the disposable test cluster did not complete");
      }
    }
  }
}

async function main() {
  const [flag, binaryDirectory, ...extra] = process.argv.slice(2);
  assert(flag === "--pg-bin" && binaryDirectory && isAbsolute(binaryDirectory) && extra.length === 0,
    "Usage: node scripts/qualify-local-postgres.mjs --pg-bin /absolute/postgresql/bin");
  await withLocalPostgres(binaryDirectory, ({ first, second }) => qualify(first, second));
  console.log("PASS PostgreSQL qualification");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`FAIL PostgreSQL qualification: ${error.message}`);
    process.exitCode = 1;
  });
}
