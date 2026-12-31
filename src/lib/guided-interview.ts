/**
 * Pure, deterministic, rules-based Guided Requirements Interview engine.
 *
 * Helps users turn a plain-language idea into a structured, editable
 * specification one contextual question at a time—100% in the browser at
 * $0 inference cost—while cleanly separating user-confirmed criteria from
 * suggested additions.
 */

import type { SpecBuilderDraft } from "./spec-builder.ts";
import type { RequirementDraftInput } from "./validation.ts";

export type IdeaCategoryId =
  | "creative-mobile"
  | "dev-cli"
  | "ai-agent"
  | "web-app"
  | "browser-ext"
  | "general";

export type InterviewStepId =
  | "idea"
  | "users"
  | "existing"
  | "capabilities"
  | "constraints"
  | "deliverable";

export interface InterviewStepMeta {
  id: InterviewStepId;
  shortLabel: string;
  question: string;
  helper: string;
}

export const INTERVIEW_STEPS: readonly InterviewStepMeta[] = [
  {
    id: "idea",
    shortLabel: "1. Idea",
    question: "What do you wish existed?",
    helper:
      "Describe the tool, app, or workflow in plain language—no technical jargon needed. Subsequent questions adapt to what you describe.",
  },
  {
    id: "users",
    shortLabel: "2. Users & Problem",
    question: "Who hits this problem, and what makes it frustrating today?",
    helper:
      "Clarifying the real scenario and pain point helps builders understand why shortcuts or generic tools fail.",
  },
  {
    id: "existing",
    shortLabel: "3. Existing Tools",
    question: "What have you already tried, and where did those options fall short?",
    helper:
      "List any apps or tools you tried (comma-separated). We'll seed them into the Existing Solutions Matrix so you can compare gaps side by side.",
  },
  {
    id: "capabilities",
    shortLabel: "4. Capabilities",
    question: "What must a working solution actually do?",
    helper:
      "Pick any suggested capabilities that fit (or add your own). Confirmed items become Must-Have criteria; unpicked suggestions stay separate.",
  },
  {
    id: "constraints",
    shortLabel: "5. Dealbreakers",
    question: "What hard constraints, exclusions, or dealbreakers apply?",
    helper:
      "Explicit constraints (offline use, no subscription, no AI features, open source, file format compatibility) prevent mismatched proposals.",
  },
  {
    id: "deliverable",
    shortLabel: "6. Deliverable & Budget",
    question: "What should the finished deliverable look like, and what pricing/license works for you?",
    helper:
      "Define what 'done' means, any optional Nice-to-Haves, and optional verification checks before reviewing your final spec.",
  },
];

export interface IdeaCategoryProfile {
  id: IdeaCategoryId;
  label: string;
  defaultTags: string[];
  suggestedUsers: string[];
  suggestedCapabilities: string[];
  suggestedConstraints: string[];
  suggestedDeliverables: string[];
}

export const IDEA_CATEGORY_PROFILES: Record<IdeaCategoryId, IdeaCategoryProfile> = {
  "creative-mobile": {
    id: "creative-mobile",
    label: "Creative / Mobile / Tablet App",
    defaultTags: ["creative-tools", "mobile-app", "local-first"],
    suggestedUsers: [
      "Illustrators and designers working on iPad or tablet",
      "Hobbyist creators tired of bloated subscription suites",
      "Artists needing fast offline editing on the go",
    ],
    suggestedCapabilities: [
      "Smooth low-latency stylus / Apple Pencil input with pressure sensitivity",
      "Precision vector pen, path, and shape editing tools",
      "Non-destructive layer management with reliable undo/redo",
      "Open and edit existing project files directly while preserving paths, layers, and text",
      "Export editable vector formats (SVG, PDF)",
      "Export high-resolution raster images (PNG)",
      "Fast startup and responsive canvas on target hardware",
      "Uncluttered workspace focused on core drawing tools",
    ],
    suggestedConstraints: [
      "Works 100% offline with local file storage",
      "No mandatory subscription (one-time purchase or free/open-source)",
      "No generative AI features (not even optional)",
      "No telemetry or usage tracking",
      "Zero cloud lock-in—files remain directly accessible on device",
    ],
    suggestedDeliverables: [
      "Native iPadOS / iOS app or TestFlight build with documented file format support",
      "Cross-platform tablet/desktop app with local file saving and demo video",
    ],
  },
  "dev-cli": {
    id: "dev-cli",
    label: "Developer CLI / Local Tool",
    defaultTags: ["cli", "developer-tools", "automation"],
    suggestedUsers: [
      "Software engineers running checks locally before opening PRs",
      "Small engineering teams standardizing CI verification scripts",
      "Power users automating repetitive file or git workflows",
    ],
    suggestedCapabilities: [
      "Single-command invocation with clear --help documentation and examples",
      "Deterministic non-zero exit codes so it integrates cleanly into CI and git hooks",
      "Optional --json output mode alongside readable terminal summaries",
      "Repository-level configuration file with sensible zero-config defaults",
    ],
    suggestedConstraints: [
      "Runs completely offline without sending source code to external APIs",
      "Cross-platform support for macOS and Linux (and Windows if feasible)",
      "Minimal runtime dependencies and fast startup (<250ms)",
      "Open-source license (MIT or Apache-2.0)",
    ],
    suggestedDeliverables: [
      "Open-source Node.js, Go, or Rust CLI repository with README and automated tests",
      "Single-binary CLI release plus sample config and CI workflow",
    ],
  },
  "ai-agent": {
    id: "ai-agent",
    label: "AI Coding Agent / Workflow Tool",
    defaultTags: ["ai-agents", "claude-code", "codex", "developer-tools"],
    suggestedUsers: [
      "Developers supervising long multi-turn Claude Code or Codex sessions",
      "Teams enforcing spec alignment and safety guardrails on agent PRs",
      "Solo builders running repeatable spec-driven workflows",
    ],
    suggestedCapabilities: [
      "Parse local agent transcripts, git diffs, or structured spec files reliably",
      "Surface concrete mismatches or failures with exact file, line, or message citations",
      "Default to safe read-only / --dry-run inspection before modifying files",
      "Export a compact Markdown or JSON summary suitable for PR comments",
    ],
    suggestedConstraints: [
      "Never store, log, or transmit raw API keys, tokens, or private secrets",
      "Provider-agnostic or local-first—no mandatory vendor lock-in",
      "Clear opt-in consent before sending any repository text to an external model",
      "Open-source core with reproducible test fixtures",
    ],
    suggestedDeliverables: [
      "Open-source CLI or desktop companion app with sample transcripts and test suite",
      "Zero-dependency Node.js / TypeScript package + GitHub Action example",
    ],
  },
  "web-app": {
    id: "web-app",
    label: "Web App / SaaS Utility",
    defaultTags: ["web-app", "productivity", "self-hosted"],
    suggestedUsers: [
      "Everyday individuals organizing personal tasks or household workflows",
      "Small teams collaborating around a focused shared tracker",
      "Privacy-conscious users replacing heavy paid SaaS subscriptions",
    ],
    suggestedCapabilities: [
      "Fast, mobile-friendly web UI that works cleanly on phone and desktop browsers",
      "Quick item creation and search/filtering in under a few clicks",
      "Full JSON or CSV export and import so users always own their data",
      "Optional shareable links or invite-only private workspaces",
    ],
    suggestedConstraints: [
      "No subscription lock-in (free, one-time, or self-hostable)",
      "Works without tracking pixels or invasive analytics",
      "Accessible keyboard navigation and clear light/dark readability",
      "Clean documentation to run locally or self-host",
    ],
    suggestedDeliverables: [
      "Live hosted web app demo plus open-source repository with setup instructions",
      "Responsive web application with local/browser storage and exportable data",
    ],
  },
  "browser-ext": {
    id: "browser-ext",
    label: "Browser Extension",
    defaultTags: ["browser-extension", "productivity", "privacy"],
    suggestedUsers: [
      "Researchers and developers managing heavy tab and reading workflows",
      "Users fixing repetitive friction on specific web tools",
    ],
    suggestedCapabilities: [
      "Lightweight popup or side panel accessible via keyboard shortcut",
      "Works on Chromium browsers (Chrome/Brave/Edge) and Firefox (Manifest V3)",
      "Export and import saved rules or items as local JSON",
      "Zero noticeable page-load slowdown on unrelated sites",
    ],
    suggestedConstraints: [
      "Minimal host permissions—no broad access to unrelated browsing history",
      "Runs 100% locally with zero remote telemetry",
      "Open-source code that can be audited and sideloaded",
    ],
    suggestedDeliverables: [
      "Auditable Manifest V3 extension repository with build steps and demo screenshots",
    ],
  },
  general: {
    id: "general",
    label: "General Software / Tool",
    defaultTags: ["software", "tools", "open-source"],
    suggestedUsers: [
      "Everyday users solving a recurring workflow bottleneck",
      "Small teams needing a focused alternative to bloated tools",
    ],
    suggestedCapabilities: [
      "Core end-to-end workflow completes cleanly with clear feedback",
      "Simple onboarding with sensible defaults and zero unnecessary clutter",
      "Import and export user data in standard open formats",
      "Clear error messages when inputs or environments are invalid",
    ],
    suggestedConstraints: [
      "Transparent, affordable pricing or open-source licensing",
      "Respects user privacy with no unnecessary data collection",
      "Works reliably offline or on standard hardware",
    ],
    suggestedDeliverables: [
      "Working application or live demo with source code and usage instructions",
    ],
  },
};

export type PricingConstraintMode = "" | "target" | "ceiling";

export const PRIMARY_TASK_OPTIONS: readonly string[] = [
  "Create original work from scratch",
  "Open and continue editing existing project files",
  "Organize, search, or review existing content",
  "Convert or batch-process existing files",
];

export interface GuidedInterviewAnswers {
  idea: string;
  customTitle: string;
  categoryOverride: IdeaCategoryId | null;
  platformContext: string;
  primaryTasks: string[];
  targetUsers: string;
  problemContext: string;
  existingToolsRaw: string;
  existingShortcomings: string;
  confirmedCapabilities: string[];
  confirmedConstraints: string[];
  customNiceToHaves: string[];
  deliverableFormat: string;
  pricingPreference: string;
  pricingMode: PricingConstraintMode;
  manualVerificationScenario: string;
  acceptanceChecks: string;
  selectedTags: string[] | null;
  skippedSteps: InterviewStepId[];
}

export function createInitialInterviewAnswers(): GuidedInterviewAnswers {
  return {
    idea: "",
    customTitle: "",
    categoryOverride: null,
    platformContext: "",
    primaryTasks: [],
    targetUsers: "",
    problemContext: "",
    existingToolsRaw: "",
    existingShortcomings: "",
    confirmedCapabilities: [],
    confirmedConstraints: [],
    customNiceToHaves: [],
    deliverableFormat: "",
    pricingPreference: "",
    pricingMode: "",
    manualVerificationScenario: "",
    acceptanceChecks: "",
    selectedTags: null,
    skippedSteps: [],
  };
}

const CATEGORY_PATTERNS: Array<{ id: IdeaCategoryId; regex: RegExp }> = [
  {
    id: "ai-agent",
    regex: /\b(claude\s*code|codex|coding\s*agent|ai\s*agent|llm|mcp|prompt|drift|agentic)\b/i,
  },
  {
    id: "creative-mobile",
    regex: /\b(ipad|ios|android|apple\s*pencil|stylus|vector|illustrat|drawing|canvas|procreate|affinity|amadine|sketch|photo|audio)\b/i,
  },
  {
    id: "browser-ext",
    regex: /\b(chrome\s*extension|firefox\s*extension|browser\s*extension|bookmark|tab\s*manager|manifest\s*v3)\b/i,
  },
  {
    id: "dev-cli",
    regex: /\b(cli|command[\s-]*line|terminal|git\b|diff|linter|script|ci\/cd|github\s*action|rust|node\.?js|repo)\b/i,
  },
  {
    id: "web-app",
    regex: /\b(web\s*app|dashboard|saas|tracker|planner|pantry|meal|calendar|booking|portal|marketplace|website)\b/i,
  },
];

export function detectIdeaCategory(ideaText: string): IdeaCategoryId {
  const text = ideaText.trim();
  if (!text) return "general";
  for (const entry of CATEGORY_PATTERNS) {
    if (entry.regex.test(text)) return entry.id;
  }
  return "general";
}

// Only collapse pure AI exclusions where one rule clearly implies the other.
// Never merge rules that carry independent obligations (telemetry, training,
// account sign-in, cloud/offline, pricing, or positive AI requirements).
const INDEPENDENT_CONSTRAINT_TOPIC =
  /\b(telemetry|tracking|analytics|training|train\s+on|account|sign[- ]?in|login|cloud|offline|local[- ]first|subscription|pricing|price|open[- ]source|privacy|data\s+collection|require(?:s|d)?\s+(?:generative\s+)?ai|must\s+(?:include|have|support)\s+(?:generative\s+)?ai)\b/i;

function aiExclusion(rule: string): "all" | "generative" | "mandatory" | null {
  const text = rule.trim().toLowerCase().replace(/\s+/g, " ").replace(/[.!]$/, "");
  if (INDEPENDENT_CONSTRAINT_TOPIC.test(text)) return null;
  if (
    /^(?:ai[- ]free|(?:no|zero|without) ai(?: features)?(?: anywhere(?: in the app)?)?(?: \(strict zero-ai\))?)$/.test(text)
  ) {
    return "all";
  }
  if (
    /^(?:no|zero|without) generative ai(?: features)?(?: anywhere(?: in the app)?)?(?: \(not even optional(?: or toggleable)?\))?$/.test(text)
  ) {
    return "generative";
  }
  if (text === "no mandatory ai features, prompts, or bundled ai tools") return "mandatory";

  // Longer custom pure-AI bans (no independent non-AI topic):
  // e.g. "No AI drawing assistants or prompts. No generative AI anywhere in the app, including optional features and paid add-ons."
  const forbidsAi =
    /\b(?:no|zero|without|never\s+(?:include|add|have|use)|strict(?:ly)?\s+(?:no|zero[- ]ai))\b[^.;]*\b(?:generative\s+)?ai\b/.test(
      text,
    ) || /\b(?:ai[- ]free|zero[- ]ai)\b/.test(text);
  if (!forbidsAi) return null;

  const bansOptionalOrEverywhere =
    /\b(?:anywhere|including\s+optional|not\s+even\s+optional|toggleable|paid\s+add-?ons?|strict\s+zero[- ]ai)\b/.test(
      text,
    );
  const mentionsGeneralAi = /\b(?:no|zero|without)\s+ai\b/.test(text);
  const mentionsGenerativeAi = /\bgenerative\s+ai\b/.test(text);

  if (mentionsGeneralAi && bansOptionalOrEverywhere) return "all";
  if (mentionsGenerativeAi) return "generative";
  if (mentionsGeneralAi) return "all";
  return null;
}

export function findOverlappingAiConstraints(constraints: readonly string[]): string[] {
  const exclusions = constraints.filter((rule) => aiExclusion(rule) !== null);
  if (exclusions.length < 2) return [];
  if (exclusions.some((rule) => aiExclusion(rule) === "all")) return exclusions;
  // Banning generative AI and banning mandatory AI are independent constraints.
  for (const kind of ["generative", "mandatory"] as const) {
    const group = exclusions.filter((rule) => aiExclusion(rule) === kind);
    if (group.length > 1) return group;
  }
  return [];
}

export function mergeOverlappingAiConstraints(constraints: readonly string[]): string[] {
  const group = findOverlappingAiConstraints(constraints);
  if (group.length < 2) return [...constraints];
  const scoreRule = (rule: string) => {
    const kind = aiExclusion(rule);
    const kindScore = kind === "all" ? 1000 : kind === "generative" ? 500 : 100;
    const scopeScore = /\b(?:anywhere|including\s+optional|not\s+even\s+optional|paid\s+add-?ons?)\b/i.test(rule)
      ? 200
      : 0;
    return kindScore + scopeScore + rule.length;
  };
  const keep = [...group].sort((a, b) => scoreRule(b) - scoreRule(a))[0];
  return constraints.filter((item, i) =>
    !group.includes(item) || (item === keep && i === constraints.indexOf(keep)),
  );
}

export function resolveInterviewProfile(answers: GuidedInterviewAnswers): IdeaCategoryProfile {
  const id = answers.categoryOverride ?? detectIdeaCategory(answers.idea);
  return IDEA_CATEGORY_PROFILES[id];
}

export const MAX_TOOL_NAME_LENGTH = 60;

export function cleanToolName(raw: string): string {
  // Keep real product names such as 1Password and 7-Zip intact.
  const name = raw.trim().replace(/^(?:[-*•]+|\d+[.)]\s+)\s*/, "").trim();
  return name.length >= 2 && name.length <= MAX_TOOL_NAME_LENGTH && !/[,;\r\n]/.test(name) ? name : "";
}

export function parseExistingToolsList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const cleaned = cleanToolName(part);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= 8) break;
  }
  return out;
}

export interface SynthesizedRequirementItem extends RequirementDraftInput {
  origin: "confirmed" | "suggested";
  isDealbreaker: boolean;
}

export interface ConditionalFollowUpPrompt {
  id: string;
  title: string;
  prompt: string;
  suggestions: Array<{ label: string; target: "capabilities" | "constraints" | "verification" }>;
}

export interface SynthesizedInterviewResult {
  category: IdeaCategoryProfile;
  draft: SpecBuilderDraft;
  items: SynthesizedRequirementItem[];
  suggestedAdditions: SynthesizedRequirementItem[];
  seededToolNames: string[];
  suggestedTitle: string;
  suggestedTags: string[];
  conditionalPrompts: ConditionalFollowUpPrompt[];
}

function buildTitleFromIdea(idea: string): string {
  const firstLine = idea
    .trim()
    .split(/[\r\n.!?]+/)[0]
    ?.replace(/\s+/g, " ")
    .trim();
  if (!firstLine) return "";
  return firstLine.length > 96 ? `${firstLine.slice(0, 93).trimEnd()}...` : firstLine;
}

/**
 * Generates a clean, capability-focused title suggestion when the opening idea
 * names an incumbent product ("alternative to X" / "replacement for X"),
 * without silently replacing what the user typed.
 */
export function buildSuggestedRevisedTitle(answers: GuidedInterviewAnswers): string {
  const base = buildTitleFromIdea(answers.idea);
  if (!base) return "";
  const stripped = base
    .replace(/\b(?:alternative|replacement|substitute)\s+(?:to|for)\s+[^,;()]+/i, "")
    .replace(/\binstead\s+of\s+[^,;()]+/i, "")
    .replace(/\s+/g, " ")
    .replace(/[\s,;:–—-]+$/, "")
    .trim();
  const platform = answers.platformContext.trim();
  const hasPlatformInBase =
    platform.length >= 2 &&
    stripped.toLowerCase().includes(platform.split(/[\s,/]+/)[0]?.toLowerCase() ?? "");
  const core = stripped.length >= 10 ? stripped : base;
  const candidate =
    platform && !hasPlatformInBase && core.length + platform.length + 5 <= 96
      ? `${core} for ${platform}`
      : core;
  return candidate.length > 96 ? `${candidate.slice(0, 93).trimEnd()}...` : candidate;
}

function detectConditionalFollowUps(
  answers: GuidedInterviewAnswers,
  category: IdeaCategoryProfile,
): ConditionalFollowUpPrompt[] {
  const combined = [
    answers.idea,
    answers.problemContext,
    answers.existingToolsRaw,
    answers.existingShortcomings,
    ...answers.primaryTasks,
    ...answers.confirmedCapabilities,
    ...answers.confirmedConstraints,
  ]
    .join(" ")
    .toLowerCase();

  const existingSuggestionKeys = new Set(
    [...category.suggestedCapabilities, ...category.suggestedConstraints].map((s) =>
      s.trim().toLowerCase(),
    ),
  );
  const dedupeSuggestions = (
    items: Array<{ label: string; target: "capabilities" | "constraints" | "verification" }>,
  ) => items.filter((item) => !existingSuggestionKeys.has(item.label.trim().toLowerCase()));

  const prompts: ConditionalFollowUpPrompt[] = [];

  if (/\b(imports?|exports?|files?|formats?|legacy|migrate|open|compatible|compatibility|affinity|illustrator|psd|docx|markdown|obsidian|scrivener)\b/.test(combined)) {
    const suggestions = dedupeSuggestions([
      {
        label: "Open existing project files directly with editable structure preserved (specify file extension & version)",
        target: "capabilities",
      },
      {
        label: "Convert existing files via an open interchange format (e.g., SVG, PDF, Markdown)",
        target: "capabilities",
      },
      {
        label: "Save and reopen projects in the app's own editable format without flattening",
        target: "capabilities",
      },
      {
        label: "Export or save back into the original legacy file format",
        target: "capabilities",
      },
      {
        label: "Hands-on test: open a copy of an old project file, edit content, save, and reopen cleanly",
        target: "verification",
      },
    ]);
    if (suggestions.length > 0) {
      prompts.push({
        id: "file-compat",
        title: "File compatibility detail",
        prompt:
          "Specify the exact file extension and legacy version (e.g., V1 vs. V2), and distinguish opening originals directly vs. converting, saving in the app's own format, and saving back.",
        suggestions,
      });
    }
  }

  if (/\b(layers?|sublayers?|nested|outlines?|chapters?|hierarch(?:y|ies)|folders?)\b/.test(combined)) {
    const suggestions = dedupeSuggestions([
      {
        label: "Support independently editable nested child layers or sub-sections (not just flat groups)",
        target: "capabilities",
      },
      {
        label: "Preserve hierarchy, locking, and visibility state across save and reopen",
        target: "capabilities",
      },
    ]);
    if (suggestions.length > 0) {
      prompts.push({
        id: "hierarchy-detail",
        title: "Structure & nesting detail",
        prompt:
          "Clarify whether flat groups suffice or whether independently editable nested layers/sections must survive save and reopen—leave unconfirmed until you decide.",
        suggestions,
      });
    }
  }

  if (/\b(no ai|ai[- ]free|without ai|generative ai|telemetry|privacy|tracking)\b/.test(combined)) {
    const alreadyHasAiConstraint = answers.confirmedConstraints.some((c) =>
      /\b(no\s+(?:generative\s+)?ai|ai[- ]free|without\s+(?:generative\s+)?ai|generative\s+ai)\b/i.test(c),
    );
    const alreadyHasTelemetryConstraint = answers.confirmedConstraints.some((c) =>
      /\b(telemetry|usage\s+tracking|analytics)\b/i.test(c),
    );
    const rawAiSuggestions: Array<{ label: string; target: "capabilities" | "constraints" | "verification" }> = [];
    if (!alreadyHasAiConstraint) {
      rawAiSuggestions.push({
        label: "No generative AI features (not even optional or toggleable)",
        target: "constraints",
      });
    }
    if (!alreadyHasTelemetryConstraint) {
      rawAiSuggestions.push({
        label: "No telemetry or usage tracking",
        target: "constraints",
      });
    }
    rawAiSuggestions.push({
      label: "No mandatory account sign-in",
      target: "constraints",
    });
    const suggestions = dedupeSuggestions(rawAiSuggestions);
    if (suggestions.length > 0) {
      prompts.push({
        id: "ai-vs-telemetry",
        title: "AI policy, telemetry & account separation",
        prompt:
          "Keep generative AI exclusions, telemetry/tracking policies, and account-sign-in requirements separate so each can be evaluated cleanly.",
        suggestions,
      });
    }
  }

  return prompts;
}

const OPINIONATED_DEFAULT_TAG_MATCHERS: Record<string, RegExp> = {
  "local-first": /\b(local[- ]?first|offline|on[- ]?device|no cloud)\b/i,
  "self-hosted": /\b(self[- ]?host|docker|on[- ]?prem)\b/i,
  "open-source": /\b(open[- ]?source|mit\b|apache|gpl|foss)\b/i,
  privacy: /\b(privacy|private|telemetry|tracking|offline)\b/i,
};

function selectConfirmedDefaultTags(
  answers: GuidedInterviewAnswers,
  category: IdeaCategoryProfile,
): string[] {
  const evidence = [
    answers.idea,
    answers.problemContext,
    answers.deliverableFormat,
    answers.pricingPreference,
    ...answers.confirmedCapabilities,
    ...answers.confirmedConstraints,
  ].join(" ");
  return category.defaultTags.filter((tag) => {
    const matcher = OPINIONATED_DEFAULT_TAG_MATCHERS[tag];
    return !matcher || matcher.test(evidence);
  });
}

function formatPricingLine(pricingPreference: string, pricingMode: PricingConstraintMode): string {
  const clean = pricingPreference.trim().replace(/\.+$/, "");
  if (!clean) return "";
  if (pricingMode === "ceiling") {
    return `${clean} (hard ceiling — do not exceed)`;
  }
  if (pricingMode === "target") {
    return `${clean} (target — flexible for the right fit)`;
  }
  return clean;
}

/**
 * Pure synthesizer that converts the user's interview answers into a clean
 * SpecBuilderDraft while strictly keeping confirmed requirements separate from
 * unconfirmed suggested additions.
 */
export function synthesizeInterviewSpec(
  answers: GuidedInterviewAnswers,
): SynthesizedInterviewResult {
  const category = resolveInterviewProfile(answers);
  const seededToolNames = parseExistingToolsList(answers.existingToolsRaw);
  const suggestedTitle = buildSuggestedRevisedTitle(answers);
  const title = answers.customTitle.trim() || buildTitleFromIdea(answers.idea);

  const descParts: string[] = [];
  if (answers.idea.trim()) {
    descParts.push(answers.idea.trim());
  }
  if (
    answers.platformContext.trim() ||
    answers.primaryTasks.length > 0 ||
    answers.targetUsers.trim() ||
    answers.problemContext.trim()
  ) {
    const lines = ["## Target Users, Platform & Problem"];
    if (answers.platformContext.trim()) {
      lines.push(`- **Platform / device & input:** ${answers.platformContext.trim()}`);
    }
    if (answers.primaryTasks.length > 0) {
      lines.push(`- **Primary task:** ${answers.primaryTasks.join("; ")}`);
    }
    if (answers.targetUsers.trim()) lines.push(`- **Intended users:** ${answers.targetUsers.trim()}`);
    if (answers.problemContext.trim()) lines.push(answers.problemContext.trim());
    descParts.push(lines.join("\n"));
  }
  if (seededToolNames.length > 0 || answers.existingShortcomings.trim()) {
    const lines = ["## Existing Options & Shortcomings"];
    if (seededToolNames.length > 0) {
      lines.push(`- **Reviewed or tried:** ${seededToolNames.join(", ")}`);
    }
    if (answers.existingShortcomings.trim()) {
      lines.push(answers.existingShortcomings.trim());
    }
    descParts.push(lines.join("\n"));
  }
  const pricingLine = formatPricingLine(answers.pricingPreference, answers.pricingMode);
  if (pricingLine) {
    descParts.push(`## Budget & Pricing Preference\n- ${pricingLine}`);
  }
  if (answers.manualVerificationScenario.trim()) {
    descParts.push(
      `## Hands-On Verification Scenario\n${answers.manualVerificationScenario.trim()}`,
    );
  }

  const confirmedItems: SynthesizedRequirementItem[] = [];
  const seenReqKeys = new Set<string>();
  const pushConfirmed = (
    rawTitle: string,
    priority: "MUST_HAVE" | "NICE_TO_HAVE",
    isDealbreaker: boolean,
  ) => {
    const cleaned = rawTitle.trim();
    if (cleaned.length < 3) return;
    const key = cleaned.toLowerCase();
    if (seenReqKeys.has(key)) return;
    seenReqKeys.add(key);
    confirmedItems.push({
      title: cleaned,
      priority,
      origin: "confirmed",
      isDealbreaker,
    });
  };

  for (const cap of answers.confirmedCapabilities) {
    pushConfirmed(cap, "MUST_HAVE", false);
  }
  for (const con of answers.confirmedConstraints) {
    pushConfirmed(con, "MUST_HAVE", true);
  }
  for (const nice of answers.customNiceToHaves) {
    pushConfirmed(nice, "NICE_TO_HAVE", false);
  }

  // Unconfirmed suggestions stay strictly separate until explicitly accepted by the user.
  const suggestedAdditions: SynthesizedRequirementItem[] = [];
  for (const cap of category.suggestedCapabilities) {
    if (!seenReqKeys.has(cap.toLowerCase())) {
      suggestedAdditions.push({
        title: cap,
        priority: "MUST_HAVE",
        origin: "suggested",
        isDealbreaker: false,
      });
    }
  }
  for (const con of category.suggestedConstraints) {
    if (!seenReqKeys.has(con.toLowerCase())) {
      suggestedAdditions.push({
        title: con,
        priority: "MUST_HAVE",
        origin: "suggested",
        isDealbreaker: true,
      });
    }
  }

  // Keep deliverable clean without repeating pricing text or adding stray trailing periods.
  const deliverable = answers.deliverableFormat.trim();

  const suggestedTags = Array.from(new Set(category.defaultTags)).slice(0, 5);
  const defaultConfirmedTags = selectConfirmedDefaultTags(answers, category);
  const activeTags =
    answers.selectedTags !== null
      ? Array.from(new Set(answers.selectedTags.map((t) => t.trim()).filter(Boolean))).slice(0, 5)
      : defaultConfirmedTags;

  const draft: SpecBuilderDraft = {
    title,
    description: descParts.join("\n\n"),
    deliverable,
    acceptanceChecks: answers.acceptanceChecks.trim(),
    tagsText: activeTags.join(", "),
    requirements: confirmedItems.map((item) => ({
      title: item.title,
      priority: item.priority,
    })),
  };

  return {
    category,
    draft,
    items: confirmedItems,
    suggestedAdditions,
    seededToolNames,
    suggestedTitle,
    suggestedTags,
    conditionalPrompts: detectConditionalFollowUps(answers, category),
  };
}
