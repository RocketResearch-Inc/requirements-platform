import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRemixProjectDraft,
  generateAcceptanceRunnerScript,
  parseAcceptanceChecks,
} from "../src/lib/acceptance-harness.ts";
import {
  clearBuilderClaim,
  listBuilderClaims,
  setBuilderClaim,
  validateBuilderClaimInput,
  type BuilderClaimRecord,
} from "../src/lib/builder-claims-service.ts";
import { loadConfig } from "../src/lib/config.ts";
import { parseCoverageReportJson } from "../src/lib/coverage-import.ts";
import { validateCreateProjectInput, validateUpdateProjectInput } from "../src/lib/validation.ts";

const config = loadConfig({ PLATFORM_MODE: "hosted" });

const requester = {
  id: "u_req",
  email: "req@example.invalid",
  username: "req",
  emailVerified: new Date(),
  role: "USER" as const,
  accountTier: "FREE" as const,
  hasActiveOfficialSubscription: false,
  hasActiveProSubscription: false,
};

const builder = {
  ...requester,
  id: "u_builder",
  email: "builder@example.invalid",
  username: "builder",
};

const unverified = { ...builder, id: "u_unv", emailVerified: null };
const stranger = { ...builder, id: "u_stranger", email: "stranger@example.invalid" };

const publicOpen = {
  id: "p_pub",
  authorId: requester.id,
  visibility: "PUBLIC" as const,
  status: "OPEN" as const,
  acceptedSolutionAuthorId: null,
  invites: [],
};

const privateOpen = {
  ...publicOpen,
  id: "p_priv",
  visibility: "PRIVATE" as const,
  invites: [
    { invitedUserId: builder.id, email: builder.email, token: "t1", expiresAt: null, revokedAt: null },
  ],
};

describe("Building Now signals, Spec Remix, and Executable Acceptance Harness", () => {
  it("enforces auth, privacy 404 isolation, non-requester check, and status gate on Building Now claims", async () => {
    assert.deepEqual(validateBuilderClaimInput({ note: "  Rust CLI with clap  " }), {
      ok: true,
      note: "Rust CLI with clap",
    });
    assert.equal(validateBuilderClaimInput({ note: "x".repeat(161) }).ok, false);
    assert.equal(validateBuilderClaimInput({ note: "bad\0note" }).ok, false);

    const store = new Map<string, BuilderClaimRecord>();
    const repo = {
      listByProject: async (projectId: string) => [...store.values()].filter((c) => c.projectId === projectId),
      upsertClaim: async (data: { projectId: string; userId: string; note: string | null }) => {
        const rec: BuilderClaimRecord = {
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        store.set(`${data.projectId}:${data.userId}`, rec);
        return rec;
      },
      deleteClaim: async (projectId: string, userId: string) => store.delete(`${projectId}:${userId}`),
    };

    for (const project of [privateOpen, null]) {
      assert.equal((await setBuilderClaim({ user: null, project, rawBody: {}, config, repo })).statusCode, 404);
      assert.equal((await clearBuilderClaim({ user: null, project, config, repo })).statusCode, 404);
    }
    assert.equal((await setBuilderClaim({ user: null, project: publicOpen, rawBody: {}, config, repo })).statusCode, 401);
    assert.equal((await setBuilderClaim({ user: unverified, project: publicOpen, rawBody: {}, config, repo })).statusCode, 403);
    assert.equal((await setBuilderClaim({ user: requester, project: publicOpen, rawBody: {}, config, repo })).statusCode, 403);
    assert.equal((await setBuilderClaim({ user: stranger, project: privateOpen, rawBody: {}, config, repo })).statusCode, 404);
    assert.equal(
      (await setBuilderClaim({
        user: builder,
        project: { ...publicOpen, status: "ACCEPTED" as const },
        rawBody: {},
        config,
        repo,
      })).statusCode,
      409,
    );

    const ok = await setBuilderClaim({
      user: builder,
      project: privateOpen,
      rawBody: { note: "Building v1 in Go" },
      config,
      repo,
    });
    assert.equal(ok.statusCode, 200);

    const listed = await listBuilderClaims({ user: builder, project: privateOpen, config, repo });
    assert.equal(listed.ok, true);
    if (listed.ok) assert.equal(listed.claims.length, 1);

    assert.equal((await listBuilderClaims({ user: stranger, project: privateOpen, config, repo })).statusCode, 404);
    assert.equal((await clearBuilderClaim({ user: builder, project: privateOpen, config, repo })).statusCode, 200);
    assert.equal(store.size, 0);
  });

  it("builds public and privacy-preserving private Spec Remix drafts", () => {
    const pubRemix = buildRemixProjectDraft({
      slug: "offline-cli",
      title: "Offline CLI",
      description: "Validate specs locally.",
      deliverable: "Single binary",
      acceptanceChecks: "REQ-1: npm test",
      tags: ["cli"],
      visibility: "PUBLIC",
      requirements: [{ title: "Work offline", details: "No fetch", priority: "MUST_HAVE" }],
    });
    assert.equal(pubRemix.title, "Offline CLI (Remix)");
    assert.equal(pubRemix.visibility, "PUBLIC");
    assert.match(pubRemix.description, /Remixed from \[Offline CLI\]\(\/projects\/offline-cli\)/);
    assert.equal(pubRemix.acceptanceChecks, "REQ-1: npm test");

    const privRemix = buildRemixProjectDraft({
      slug: "secret-internal",
      title: "Secret Tool",
      description: "Internal context.",
      deliverable: "Script",
      tags: ["internal"],
      visibility: "PRIVATE",
      requirements: [{ title: "Stay private", priority: "MUST_HAVE" }],
    });
    assert.equal(privRemix.visibility, "PRIVATE");
    assert.equal(privRemix.sourceSlug, null);
    assert.doesNotMatch(privRemix.description, /secret-internal/);
  });

  it("parses acceptance checks, defaults generated runner to --dry-run, and emits importable coverage JSON on --run", (t) => {
    const parsed = parseAcceptanceChecks("# comment\nREQ-1: node -e \"process.exit(0)\"\n[req-2] - node -e \"process.exit(1)\"\nnode --version\n");
    assert.equal(parsed.length, 3);
    const longCommand = "echo " + "a".repeat(420);
    assert.equal(parseAcceptanceChecks(longCommand)[0].command, longCommand);
    assert.equal(validateUpdateProjectInput({acceptanceChecks:"echo \u001b[2J"}).ok, false);
    assert.equal(validateUpdateProjectInput({acceptanceChecks:Array(51).fill("echo ok").join("\n")}).ok, false);
    assert.equal(parsed[0].requirementKey, "REQ-1");
    assert.equal(parsed[1].requirementKey, "REQ-2");
    assert.equal(parsed[2].requirementKey, null);

    const script = generateAcceptanceRunnerScript({
      appName: "GetReqs",
      slug: "demo-cli",
      title: "Demo CLI",
      requirements: [
        { title: "Pass smoke check", priority: "MUST_HAVE" },
        { title: "Optional stretch", priority: "NICE_TO_HAVE" },
      ],
      acceptanceChecks: 'REQ-1: node -e "console.log(123)"',
    });

    const dir = mkdtempSync(join(tmpdir(), "getreqs-harness-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const scriptPath = join(dir, "verify-demo-cli.mjs");
    const outPath = join(dir, "coverage.json");
    writeFileSync(scriptPath, script, "utf8");

    // Dry-run succeeds without writing coverage file
    const dry = spawnSync(process.execPath, [scriptPath, "--out", outPath], { encoding: "utf8" });
    assert.equal(dry.status, 0);
    assert.match(dry.stdout, /Dry run for "Demo CLI"/);

    const both = spawnSync(process.execPath, [scriptPath, "--run", "--dry-run", "--out", outPath], { encoding: "utf8" });
    assert.equal(both.status, 0);
    assert.match(both.stdout, /Dry run/);
    assert.throws(() => readFileSync(outPath), { code: "ENOENT" });

    // Explicit --run executes local check and emits valid getreqs.coverage.v1 JSON
    const run = spawnSync(process.execPath, [scriptPath, "--run", "--out", outPath], { encoding: "utf8" });
    assert.equal(run.status, 0);
    const rawCoverage = readFileSync(outPath, "utf8");
    const imported = parseCoverageReportJson(rawCoverage, [
      { id: "r1", title: "Pass smoke check" },
      { id: "r2", title: "Optional stretch" },
    ]);
    assert.equal(imported.ok, true);
    if (imported.ok) {
      assert.equal(imported.updates.r1.status, "MET");
      assert.equal(imported.updates.r2.status, "PROPOSED");
    }
  });

  it("validates optional acceptanceChecks and wires health/API/UI guards", () => {
    const created = validateCreateProjectInput({
      title: "Spec With Checks",
      description: "A project with executable local checks.",
      deliverable: "CLI + tests",
      acceptanceChecks: "REQ-1: pnpm test",
      requirements: [{ title: "Pass tests", priority: "MUST_HAVE" }],
    });
    assert.equal(created.ok, true);
    if (created.ok) assert.equal(created.data.acceptanceChecks, "REQ-1: pnpm test");

    const updated = validateUpdateProjectInput({ acceptanceChecks: "" });
    assert.equal(updated.ok, true);
    if (updated.ok) assert.equal(updated.data.acceptanceChecks, null);

    const health = readFileSync(new URL("../src/app/api/health/route.ts", import.meta.url), "utf8");
    assert.match(health, /'ProjectBuilderClaim'/);
    assert.match(health, /\('Project', 'acceptanceChecks'\)/);

    const detail = readFileSync(new URL("../src/app/projects/[slug]/page.tsx", import.meta.url), "utf8");
    assert.match(detail, /BuildingNowPanel/);
    assert.match(detail, /AcceptanceHarnessPanel/);
    assert.match(detail, /Remix Spec/);
  });
});
