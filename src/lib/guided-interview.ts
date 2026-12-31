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
      "Clean vector or layer editing with non-destructive undo/redo",
      "Import and export open standard formats (SVG, PNG, PDF) without quality loss",
      "Fast startup and uncluttered workspace focused on core drawing workflows",
    ],
    suggestedConstraints: [
      "Works 100% offline with local file storage",
      "No mandatory subscription (one-time purchase or free/open-source)",
      "AI-free workspace with no generative AI prompts or telemetry",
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

export interface GuidedInterviewAnswers {
  idea: string;
  categoryOverride: IdeaCategoryId | null;
  targetUsers: string;
  problemContext: string;
  existingToolsRaw: string;
  existingShortcomings: string;
  confirmedCapabilities: string[];
  confirmedConstraints: string[];
  customNiceToHaves: string[];
  deliverableFormat: string;
  pricingPreference: string;
  acceptanceChecks: string;
  skippedSteps: InterviewStepId[];
}

export function createInitialInterviewAnswers(): GuidedInterviewAnswers {
  return {
    idea: "",
    categoryOverride: null,
    targetUsers: "",
    problemContext: "",
    existingToolsRaw: "",
    existingShortcomings: "",
    confirmedCapabilities: [],
    confirmedConstraints: [],
    customNiceToHaves: [],
    deliverableFormat: "",
    pricingPreference: "",
    acceptanceChecks: "",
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

export function resolveInterviewProfile(answers: GuidedInterviewAnswers): IdeaCategoryProfile {
  const id = answers.categoryOverride ?? detectIdeaCategory(answers.idea);
  return IDEA_CATEGORY_PROFILES[id];
}

export function parseExistingToolsList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n,;]+/)) {
    const cleaned = part.trim().replace(/^[-*•\d.)\s]+/, "").trim();
    if (cleaned.length < 2 || cleaned.length > 60) continue;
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

export interface SynthesizedInterviewResult {
  category: IdeaCategoryProfile;
  draft: SpecBuilderDraft;
  items: SynthesizedRequirementItem[];
  suggestedAdditions: SynthesizedRequirementItem[];
  seededToolNames: string[];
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
 * Pure synthesizer that converts the user's interview answers into a clean
 * SpecBuilderDraft while strictly keeping confirmed requirements separate from
 * unconfirmed suggested additions.
 */
export function synthesizeInterviewSpec(
  answers: GuidedInterviewAnswers,
): SynthesizedInterviewResult {
  const category = resolveInterviewProfile(answers);
  const seededToolNames = parseExistingToolsList(answers.existingToolsRaw);
  const title = buildTitleFromIdea(answers.idea);

  const descParts: string[] = [];
  if (answers.idea.trim()) {
    descParts.push(answers.idea.trim());
  }
  if (answers.targetUsers.trim() || answers.problemContext.trim()) {
    const lines = ["## Target Users & Problem"];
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
  if (answers.pricingPreference.trim()) {
    descParts.push(`## Budget & Pricing Preference\n${answers.pricingPreference.trim()}`);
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

  const deliverableParts: string[] = [];
  if (answers.deliverableFormat.trim()) {
    deliverableParts.push(answers.deliverableFormat.trim());
  }
  if (answers.pricingPreference.trim()) {
    deliverableParts.push(`Pricing / license preference: ${answers.pricingPreference.trim()}.`);
  }

  const tags = Array.from(new Set(category.defaultTags)).slice(0, 5);

  const draft: SpecBuilderDraft = {
    title,
    description: descParts.join("\n\n"),
    deliverable: deliverableParts.join(" "),
    acceptanceChecks: answers.acceptanceChecks.trim(),
    tagsText: tags.join(", "),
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
  };
}
