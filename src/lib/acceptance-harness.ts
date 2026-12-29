/**
 * Pure, zero-dependency helpers for:
 * 1. Optional executable acceptance checks & safe local/CI verification harness
 *    generation (NEVER executes untrusted commands server-side; generated runner
 *    defaults to `--dry-run` so builders inspect commands before running `--run`).
 * 2. Spec Remix / Fork draft creation (strictly preserves PRIVATE visibility
 *    and omits private source links).
 */

import type { ProjectVisibility } from "./entitlements.ts";
import { formatRequirementKey } from "./spec-markdown.ts";
import type { RequirementDraftInput } from "./validation.ts";

export interface ParsedAcceptanceCheck {
  requirementKey: string | null;
  command: string;
}

export interface AcceptanceHarnessSpecInput {
  appName: string;
  slug: string;
  title: string;
  requirements: ReadonlyArray<{
    title: string;
    priority: "MUST_HAVE" | "NICE_TO_HAVE";
  }>;
  acceptanceChecks?: string | null;
}

export interface RemixProjectSource {
  slug: string;
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks?: string | null;
  tags: readonly string[];
  visibility: ProjectVisibility;
  requirements: ReadonlyArray<{
    title: string;
    details?: string | null;
    priority: "MUST_HAVE" | "NICE_TO_HAVE";
  }>;
}

export interface RemixProjectDraft {
  sourceSlug: string | null;
  sourceTitle: string;
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks: string;
  tags: string[];
  visibility: ProjectVisibility;
  requirements: RequirementDraftInput[];
}

const REQ_PREFIX_RE = /^\[?(REQ-\d+)\]?\s*[:\-–]\s*(.+)$/i;

/**
 * Parses optional multiline acceptance check definitions authored by a requester.
 * Supports:
 * - `REQ-1: npm test -- --grep offline`
 * - `[REQ-2] cargo test --release`
 * - Plain command lines (associated with general verification)
 * Comments starting with `#` and blank lines are ignored.
 */
export function parseAcceptanceChecks(raw: string | null | undefined): ParsedAcceptanceCheck[] {
  if (!raw || typeof raw !== "string") return [];
  const results: ParsedAcceptanceCheck[] = [];
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.replace(/\0/g, "").trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = REQ_PREFIX_RE.exec(trimmed);
    if (match) {
      const command = match[2]!.trim();
      if (command) {
        results.push({
          requirementKey: match[1]!.toUpperCase(),
          command: command,
        });
      }
    } else {
      results.push({
        requirementKey: null,
        command: trimmed,
      });
    }

  }
  return results;
}

/**
 * Generates a self-contained, zero-dependency Node.js local/CI verification script
 * (`verify-<slug>.mjs`) that previews commands by default (`--dry-run`) and, when
 * invoked with `--run`, executes each check locally and writes `getreqs-coverage.json`
 * (`schemaVersion: "getreqs.coverage.v1"`) ready to import in SolutionProposalForm.
 */
export function generateAcceptanceRunnerScript(input: AcceptanceHarnessSpecInput): string {
  const parsed = parseAcceptanceChecks(input.acceptanceChecks);
  // Never interpolate project metadata into executable source comments.
  const filenameSlug = input.slug.replace(/[^a-z0-9-]/gi, "-").slice(0, 72) || "spec";
  const commandByKey = new Map<string, string[]>();
  const globalChecks: string[] = [];

  for (const item of parsed) {
    if (item.requirementKey) {
      const list = commandByKey.get(item.requirementKey) ?? [];
      list.push(item.command);
      commandByKey.set(item.requirementKey, list);
    } else {
      globalChecks.push(item.command);
    }
  }

  const checkEntries = input.requirements.map((req, index) => {
    const key = formatRequirementKey(index);
    const cmds = commandByKey.get(key) ?? [];
    return {
      requirement: key,
      priority: req.priority,
      title: req.title.trim(),
      commands: cmds,
    };
  });

  const payload = {
    appName: input.appName,
    slug: input.slug,
    title: input.title.trim(),
    checks: checkEntries,
    globalChecks,
  };

  return [
    "#!/usr/bin/env node",
    "// Generated acceptance checks. Commands are untrusted shell input.",
    "// Safety: defaults to --dry-run so you can inspect every command before running.",
    "// Run locally or in CI with: node verify-" + filenameSlug + ".mjs --run",
    "",
    'import { spawnSync } from "node:child_process";',
    'import { writeFileSync } from "node:fs";',
    "",
    `const SPEC = ${JSON.stringify(payload, null, 2)};`,
    "",
    'const shouldRun = process.argv[2] === "--run" && !process.argv.slice(2).includes("--dry-run");',
    'const outIdx = process.argv.indexOf("--out");',
    'const outFile = outIdx >= 0 && process.argv[outIdx + 1] ? process.argv[outIdx + 1] : "getreqs-coverage.json";',
    "",
    "if (!shouldRun) {",
    '  console.log("Untrusted shell commands. Review in isolation without secrets. Commands are JSON quoted.");',
    '  console.log(`Dry run for ${JSON.stringify(SPEC.title)} (${SPEC.checks.length} requirements).`);',
    '  console.log("Inspect the commands below, then re-run with --run to execute locally and emit", outFile);',
    '  console.log("");',
    "  for (const item of SPEC.checks) {",
    '    const cmds = item.commands.length ? JSON.stringify(item.commands) : "(manual check — add a command or verify manually)";',
    '    console.log(`  [${item.requirement}] (${item.priority}) ${JSON.stringify(item.title)}`);',
    '    console.log(`      cmd: ${cmds}`);',
    "  }",
    "  if (SPEC.globalChecks.length) {",
    '    console.log("\\n  Global acceptance checks:");',
    "    for (const cmd of SPEC.globalChecks) console.log(`      cmd: ${JSON.stringify(cmd)}`);",
    "  }",
    "  process.exit(0);",
    "}",
    "",
    "function runCommand(cmd) {",
    '  const res = spawnSync(cmd, { shell: true, encoding: "utf8", timeout: 120_000 });',
    "  const passed = res.status === 0;",
    '  const snippet = ((res.stdout || "") + " " + (res.stderr || "")).replace(/\\s+/g, " ").trim().slice(0, 180);',
    "  return { passed, exitCode: res.status ?? -1, snippet };",
    "}",
    "",
    "const responses = [];",
    "let failedMust = 0;",
    "",
    "for (const item of SPEC.checks) {",
    "  if (item.commands.length === 0) {",
    '    console.log(`- [${item.requirement}] SKIP (no automated command) — ${JSON.stringify(item.title)}`);',
    '    responses.push({ requirement: item.requirement, status: "PROPOSED", notes: "No automated command configured; verify manually." });',
    "    continue;",
    "  }",
    "  let allPassed = true;",
    "  const notes = [];",
    "  for (const cmd of item.commands) {",
    "    const r = runCommand(cmd);",
    "    if (!r.passed) allPassed = false;",
    '    notes.push(`${r.passed ? "PASS" : "FAIL"} (exit ${r.exitCode}): ${cmd}`);',
    "  }",
    '  const status = allPassed ? "MET" : "PROPOSED";',
    '  if (!allPassed && item.priority === "MUST_HAVE") failedMust++;',
    '  console.log(`${allPassed ? "PASS" : "FAIL"} [${item.requirement}] ${JSON.stringify(item.title)}`);',
    '  responses.push({ requirement: item.requirement, status, notes: notes.join(" | ").slice(0, 380) });',
    "}",
    "",
    "for (const cmd of SPEC.globalChecks) {",
    "  const r = runCommand(cmd);",
    '  console.log(`${r.passed ? "PASS" : "FAIL"} [GLOBAL] ${cmd} (exit ${r.exitCode})`);',
    "  if (!r.passed) failedMust++;",
    "}",
    "",
    "const report = {",
    '  schemaVersion: "getreqs.coverage.v1",',
    "  specSlug: SPEC.slug,",
    "  generatedAt: new Date().toISOString(),",
    "  responses,",
    "};",
    "writeFileSync(outFile, JSON.stringify(report, null, 2) + \"\\n\", \"utf8\");",
    'console.log(`\\nWrote ${outFile}. Import it in ${SPEC.appName} -> Propose a Solution -> Import JSON (Optional).`);',
    "process.exit(failedMust > 0 ? 1 : 0);",
    "",
  ].join("\n");
}

/**
 * Builds a clean, editable remix draft from an accessible source project.
 * Strictly preserves PRIVATE visibility and omits source links for PRIVATE specs.
 */
export function buildRemixProjectDraft(source: RemixProjectSource): RemixProjectDraft {
  const baseTitle = source.title.trim().replace(/\s*\(Remix\)$/i, "");
  const title = `${baseTitle} (Remix)`.slice(0, 140);
  const attribution =
    source.visibility === "PUBLIC"
      ? `> Remixed from [${source.title.trim()}](/projects/${encodeURIComponent(source.slug)})\n\n`
      : "";
  const description = `${attribution}${source.description.trim()}`.slice(0, 10_000);

  return {
    sourceSlug: source.visibility === "PUBLIC" ? source.slug : null,
    sourceTitle: source.title.trim(),
    title,
    description,
    deliverable: source.deliverable.trim().slice(0, 2000),
    acceptanceChecks: (source.acceptanceChecks ?? "").trim().slice(0, 4000),
    tags: [...source.tags].slice(0, 8),
    visibility: source.visibility === "PRIVATE" ? "PRIVATE" : "PUBLIC",
    requirements: source.requirements.slice(0, 50).map((req) => ({
      title: req.title.trim().slice(0, 300),
      details: req.details?.trim() ? req.details.trim().slice(0, 2000) : undefined,
      priority: req.priority,
    })),
  };
}
