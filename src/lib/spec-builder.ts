/**
 * Pure, browser-safe logic for the free zero-signup Spec Builder workbench.
 * Runs 100% locally without AI inference, authentication, or database writes.
 */

import {
  buildPortableSpecDocument,
  formatProjectSpecMarkdown,
} from "./spec-markdown.ts";
import { parseTagsInput, type RequirementDraftInput } from "./validation.ts";

export interface SpecBuilderDraft {
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks: string;
  tagsText: string;
  requirements: RequirementDraftInput[];
}

export interface SpecCompletenessCheck {
  id: string;
  label: string;
  passed: boolean;
  hint: string;
  weight: number;
  optional?: boolean;
}

export interface SpecCompletenessReport {
  score: number;
  maxScore: number;
  grade: "Ready to share" | "Strong draft" | "Needs detail";
  checks: SpecCompletenessCheck[];
}

export interface SpecBuilderPreset {
  id: string;
  label: string;
  audience: string;
  draft: SpecBuilderDraft;
}

export const SPEC_BUILDER_PRESETS: readonly SpecBuilderPreset[] = [
  {
    id: "dev-cli",
    label: "Developer CLI Tool",
    audience: "Builders & AI Agents",
    draft: {
      title: "Local git diff reviewer that flags unintended config changes",
      description:
        "Before opening a pull request, teams often accidentally modify environment defaults, lockfiles, or CI settings alongside feature code. We need a fast, offline CLI that inspects staged git diffs against a small rule file and flags risky config changes with exact file and line citations.",
      deliverable:
        "An open-source Node.js or Rust CLI published with single-command install, JSON and human-readable terminal output, and a sample ruleset.",
      acceptanceChecks:
        "pnpm typecheck\npnpm test\nnode dist/cli.js --help",
      tagsText: "cli, developer-tools, git, code-review",
      requirements: [
        {
          title: "Inspect staged diffs offline without sending code to external APIs",
          priority: "MUST_HAVE",
        },
        {
          title: "Support user-defined glob and regex rules in a repository config file",
          priority: "MUST_HAVE",
        },
        {
          title: "Exit non-zero when a blocking rule triggers so it works in pre-commit and CI",
          priority: "MUST_HAVE",
        },
        {
          title: "Emit optional --json output for IDE and coding-agent consumption",
          priority: "NICE_TO_HAVE",
        },
      ],
    },
  },
  {
    id: "app-idea",
    label: "Everyday App Idea",
    audience: "Non-Technical Requesters",
    draft: {
      title: "Shared pantry and meal planner that tracks expiry dates without subscriptions",
      description:
        "Households throw away groceries simply because nobody notices what expires this week. We want a simple web or mobile app where family members scan or type pantry items, see what expires soon, and generate a short meal plan using ingredients already on hand.",
      deliverable:
        "A working responsive web app with a live demo link, local or self-hostable storage, and clear setup instructions.",
      acceptanceChecks: "",
      tagsText: "productivity, household, local-first, web-app",
      requirements: [
        {
          title: "Add pantry items with name, quantity, and optional expiry date in under 10 seconds",
          priority: "MUST_HAVE",
        },
        {
          title: "Highlight items expiring within 3 days on the main dashboard",
          priority: "MUST_HAVE",
        },
        {
          title: "Filter saved recipes by ingredients currently in stock",
          priority: "MUST_HAVE",
        },
        {
          title: "Export and import pantry data as JSON so users own their list",
          priority: "NICE_TO_HAVE",
        },
      ],
    },
  },
  {
    id: "agent-workflow",
    label: "AI Coding Agent Guardrail",
    audience: "Claude Code & Codex",
    draft: {
      title: "Test-coverage regression checker for AI coding agent pull requests",
      description:
        "When AI coding agents refactor modules, they occasionally delete or weaken assertions to make tests pass. We need a lightweight checker that compares test counts and assertion deltas between base and head commits and warns reviewers before merge.",
      deliverable:
        "A zero-dependency CLI script and GitHub Action workflow with documented exit codes and sample test fixtures.",
      acceptanceChecks: "npm test\nnode bin/check-tests.mjs --self-test",
      tagsText: "ai-agents, claude-code, codex, testing",
      requirements: [
        {
          title: "Detect net decreases in test cases or assertion counts on modified test files",
          priority: "MUST_HAVE",
        },
        {
          title: "Flag newly skipped tests (.skip, xit, pytest.mark.skip) introduced in the diff",
          priority: "MUST_HAVE",
        },
        {
          title: "Print a concise Markdown summary suitable for a pull request comment",
          priority: "MUST_HAVE",
        },
        {
          title: "Allow explicit per-file opt-outs via a reviewed comment marker",
          priority: "NICE_TO_HAVE",
        },
      ],
    },
  },
];

export function evaluateSpecCompleteness(draft: SpecBuilderDraft): SpecCompletenessReport {
  const titleLen = draft.title.trim().length;
  const descLen = draft.description.trim().length;
  const deliverableLen = draft.deliverable.trim().length;
  const validReqs = draft.requirements.filter((r) => r.title.trim().length >= 3);
  const mustCount = validReqs.filter((r) => r.priority === "MUST_HAVE").length;
  const tags = parseTagsInput(draft.tagsText);
  const hasChecks = draft.acceptanceChecks
    .split(/\r?\n/)
    .some((line) => line.trim().length > 0);
  const hasManualScenario = /##\s*Hands-On Verification Scenario/i.test(draft.description);

  const checks: SpecCompletenessCheck[] = [
    {
      id: "title",
      label: "Specific, descriptive title",
      passed: titleLen >= 12,
      hint: "Aim for at least 12 characters describing the concrete tool or outcome.",
      weight: 15,
    },
    {
      id: "description",
      label: "Clear problem context & user scenario",
      passed: descLen >= 80,
      hint: "Explain who hits this problem, why existing options fall short, and key constraints (80+ chars).",
      weight: 25,
    },
    {
      id: "deliverable",
      label: "Concrete expected deliverable",
      passed: deliverableLen >= 30,
      hint: "Specify what 'done' looks like (CLI, hosted web app, tablet app, browser extension, etc.).",
      weight: 20,
    },
    {
      id: "must-haves",
      label: "At least 3 Must-Have criteria",
      passed: mustCount >= 3,
      hint: "Break the core behavior into 3+ verifiable Must-Have items so solutions can be compared.",
      weight: 30,
    },
    {
      id: "tags",
      label: "Topic tags for discoverability",
      passed: tags.length >= 2,
      hint: "Add 2–5 tags (e.g., cli, creative-tools, productivity) so builders can find your spec.",
      weight: 10,
    },
    {
      id: "verification",
      label: "Optional verification scenario or check commands",
      passed: hasChecks || hasManualScenario,
      hint: "Optional (no score deduction): add a hands-on test scenario or CI commands.",
      weight: 0,
      optional: true,
    },
  ];

  const maxScore = checks.reduce((sum, c) => sum + c.weight, 0);
  const score = checks.reduce((sum, c) => sum + (c.passed ? c.weight : 0), 0);
  const grade: SpecCompletenessReport["grade"] =
    score >= 85 ? "Ready to share" : score >= 55 ? "Strong draft" : "Needs detail";

  return { score, maxScore, grade, checks };
}

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return slug || "draft-spec";
}

export function buildClientSpecExports(draft: SpecBuilderDraft, appName: string): {
  filenameBase: string;
  markdown: string;
  specJson: string;
  tags: string[];
} {
  const title = draft.title.trim() || "Untitled Software Specification";
  const description =
    draft.description.trim() || "Describe the problem context and key constraints here.";
  const deliverable =
    draft.deliverable.trim() || "Specify the concrete deliverable expected from a builder.";
  const tags = parseTagsInput(draft.tagsText);
  const requirements = draft.requirements
    .filter((r) => r.title.trim().length > 0)
    .map((r, idx) => ({
      order: idx,
      title: r.title.trim(),
      details: r.details?.trim() || null,
      priority: r.priority,
    }));
  const slug = slugifyTitle(title);
  const acceptanceChecks = draft.acceptanceChecks.trim() || null;

  const markdown = formatProjectSpecMarkdown({
    appName,
    title,
    description,
    deliverable,
    acceptanceChecks,
    tags,
    status: "OPEN",
    visibility: "PUBLIC",
    requirements,
    projectUrl: null,
  });

  const specJson = JSON.stringify(
    buildPortableSpecDocument({
      appName,
      slug,
      title,
      description,
      deliverable,
      acceptanceChecks,
      status: "OPEN",
      visibility: "PUBLIC",
      tags,
      requirements,
      projectUrl: null,
    }),
    null,
    2,
  );

  return {
    filenameBase: slug,
    markdown,
    specJson,
    tags,
  };
}
