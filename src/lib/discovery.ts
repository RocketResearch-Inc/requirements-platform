/**
 * Pure discovery helpers shared by `/llms.txt`, `/sitemap.xml`, and public
 * discovery landing hubs. Strictly filters out non-public or auth-gated instances.
 */

import type { PlatformConfig } from "./config.ts";
import type { QualifiedTopicSummary } from "./topics.ts";

export function isPublicDiscoveryEnabled(
  config: Pick<
    PlatformConfig,
    "allowReadOnlyPreview" | "requireAuthToBrowse" | "restrictedBeta" | "selfEnrollBeta"
  >,
): boolean {
  if (config.allowReadOnlyPreview || config.requireAuthToBrowse) return false;
  if (config.restrictedBeta && !config.selfEnrollBeta) return false;
  return true;
}

export interface LlmsProjectEntry {
  slug: string;
  title: string;
  status: string;
  requirementCount: number;
  voteCount: number;
}

export function buildLlmsTxt(input: {
  appName: string;
  appUrl: string;
  description: string;
  openSourceRepoUrl?: string;
  qualifiedTopics: readonly Pick<QualifiedTopicSummary, "slug" | "label" | "totalSpecs">[];
  recentProjects: readonly LlmsProjectEntry[];
}): string {
  const origin = input.appUrl.replace(/\/+$/, "");
  const lines: string[] = [
    `# ${input.appName}`,
    "",
    `> ${input.description}`,
    "",
    `${input.appName} is a public and invite-only software requirements platform where anyone can describe a software need as itemized Must-Have and Nice-to-Have criteria, gather community votes on public specs, export portable specs for AI coding agents (Claude Code, Codex) or human builders, and compare working solutions requirement by requirement.`,
    "",
    "## Core Entry Points",
    `- [Feed & Directory](${origin}/): Browse public software specifications sorted by trending, votes, or newest.`,
    `- [Explore Requirements](${origin}/explore): Filter public specs by status (Open, Accepted), topic tag, or search query.`,
    `- [Post an Idea Guide](${origin}/post-an-idea): How non-technical and technical requesters turn an app idea into developer-ready requirements.`,
    `- [AI Coding Specs Guide](${origin}/ai-coding-specs): How builders use portable REQ-1 Markdown/JSON specs, safe --dry-run acceptance harnesses, and GitHub README badges.`,
    `- [Free Spec Builder](${origin}/spec-builder): Browser-only, zero-signup requirements builder with completeness scoring and 1-click Markdown/JSON export.`,
    `- [About ${input.appName}](${origin}/about): How the platform works, community norms, and open-source foundations.`,
  ];

  if (input.openSourceRepoUrl) {
    lines.push(`- [Open-Source Core (MIT)](${input.openSourceRepoUrl}): Self-hostable Next.js + PostgreSQL core repository.`);
  }

  lines.push(
    "",
    "## Machine-Readable Formats",
    `- Sitemap: ${origin}/sitemap.xml`,
    `- Public Project Spec JSON (schema \`getreqs.spec.v1\`): ${origin}/api/projects/<slug>/spec`,
    `- Public Project Coverage Badge SVG: ${origin}/projects/<slug>/badge.svg`,
    `- Public Project Social Card PNG: ${origin}/projects/<slug>/og`,
  );

  if (input.qualifiedTopics.length > 0) {
    lines.push("", "## Active Topic Hubs");
    for (const topic of input.qualifiedTopics) {
      lines.push(
        `- [${topic.label}](${origin}/topics/${encodeURIComponent(topic.slug)}): ${topic.totalSpecs} public specs`,
      );
    }
  }

  if (input.recentProjects.length > 0) {
    lines.push("", "## Public Specifications");
    for (const proj of input.recentProjects.slice(0, 12)) {
      // Public titles are untrusted Markdown, including newlines and link delimiters.
      const label = proj.title.replace(/\s+/g, " ").replace(/[\\[\]<>]/g, "\\$&");
      lines.push(
        `- [${label}](${origin}/projects/${encodeURIComponent(proj.slug)}) (${proj.status}, ${proj.requirementCount} requirements, ${proj.voteCount} votes)`,
      );
    }
  }

  lines.push(
    "",
    "## Policies",
    `- [Privacy Policy](${origin}/privacy)`,
    `- [Terms](${origin}/terms)`,
    `- [Moderation Policy](${origin}/moderation)`,
    "",
  );

  return lines.join("\n");
}
