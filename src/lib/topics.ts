/**
 * Criteria-gated programmatic topic hub helpers.
 *
 * A topic page (`/topics/[tag]`) is only eligible for search indexing and
 * inclusion in `/sitemap.xml` once it reaches `TOPIC_MIN_PUBLIC_SPECS`
 * published public specs. Below that threshold, routes stay `noindex` (or 404
 * when 0 specs exist) so thin or empty tag pages never pollute crawl budget.
 */

export const TOPIC_MIN_PUBLIC_SPECS = 3;

export const TOPIC_SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export interface TopicMetadata {
  label: string;
  description: string;
}

const CURATED_TOPICS: Record<string, TopicMetadata> = {
  "ai-agents": {
    label: "AI Agents",
    description:
      "Structured software specifications for AI coding agents, workflow monitors, guardrails, and agent-ready developer tools.",
  },
  "developer-tools": {
    label: "Developer Tools",
    description:
      "Open and shipped specifications for CLIs, debugging utilities, code review assistants, and local engineering workflows.",
  },
  "claude-code": {
    label: "Claude Code",
    description:
      "Requirements specs, guardrails, and companion tools designed for building and reviewing software with Claude Code.",
  },
  codex: {
    label: "Codex",
    description:
      "Specifications and companion utilities structured for Codex and autonomous coding-agent sessions.",
  },
  cli: {
    label: "CLI Tools",
    description:
      "Command-line utilities with clear input/output contracts, Must-Have criteria, and repeatable acceptance checks.",
  },
  automation: {
    label: "Automation",
    description:
      "Workflow automation specs, local scripts, and lightweight integration tools requested and ranked by the community.",
  },
  productivity: {
    label: "Productivity",
    description:
      "Focused tools for writing, planning, personal knowledge management, and everyday workflow friction.",
  },
  privacy: {
    label: "Privacy & Local-First",
    description:
      "Privacy-respecting, local-first, and zero-custody software specifications with explicit security constraints.",
  },
  "self-hosted": {
    label: "Self-Hosted",
    description:
      "Self-hostable web apps and services designed to run cleanly on personal servers or team infrastructure.",
  },
  "open-source": {
    label: "Open Source",
    description:
      "Community-ranked specifications for open-source software, libraries, and transparent public deliverables.",
  },
  accessibility: {
    label: "Accessibility",
    description:
      "Accessible software requests with explicit keyboard, screen-reader, and inclusive usability requirements.",
  },
  education: {
    label: "Education",
    description:
      "Learning tools, interactive practice utilities, and classroom-friendly software specifications.",
  },
  monitoring: {
    label: "Monitoring & Observability",
    description:
      "Lightweight monitoring, drift detection, and diagnostic tools defined with verifiable acceptance criteria.",
  },
  requirements: {
    label: "Requirements & Product Specs",
    description:
      "Tools for collecting software requirements, structuring specifications, and evaluating working implementations.",
  },
};

export function normalizeTopicSlug(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase();
  return TOPIC_SLUG_PATTERN.test(cleaned) ? cleaned : null;
}

export function formatTopicLabel(slug: string): string {
  const curated = Object.hasOwn(CURATED_TOPICS, slug) ? CURATED_TOPICS[slug] : undefined;
  if (curated) return curated.label;
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function describeTopic(slug: string, appName: string): TopicMetadata {
  const curated = Object.hasOwn(CURATED_TOPICS, slug) ? CURATED_TOPICS[slug] : undefined;
  if (curated) return curated;
  const label = formatTopicLabel(slug);
  return {
    label,
    description: `Community-ranked ${label} software requirements, open specifications, and accepted implementations on ${appName}.`,
  };
}

export interface TopicProjectSummary {
  slug: string;
  status: string;
  tags: readonly string[];
  voteCount: number;
  updatedAt: Date | string;
  solutionCount?: number;
  mustHaveCount?: number;
}

export interface QualifiedTopicSummary {
  slug: string;
  label: string;
  description: string;
  totalSpecs: number;
  openSpecs: number;
  acceptedSpecs: number;
  totalVotes: number;
  totalSolutions: number;
  latestUpdatedAt: Date;
  relatedTopics: string[];
  qualified: boolean;
}

/**
 * Pure aggregator over public non-draft projects that determines which topic
 * slugs satisfy programmatic hub eligibility (`totalSpecs >= minSpecs` and at
 * least one open, evaluating, or accepted spec).
 */
export function aggregateTopics(
  projects: readonly TopicProjectSummary[],
  appName: string,
  minSpecs = TOPIC_MIN_PUBLIC_SPECS,
): QualifiedTopicSummary[] {
  const bySlug = new Map<
    string,
    {
      totalSpecs: number;
      openSpecs: number;
      acceptedSpecs: number;
      totalVotes: number;
      totalSolutions: number;
      latestUpdatedAt: Date;
      coTags: Map<string, number>;
    }
  >();

  for (const project of projects) {
    const uniqueTags = Array.from(
      new Set(
        project.tags
          .map((t) => normalizeTopicSlug(t))
          .filter((t): t is string => t !== null),
      ),
    );
    const updatedAt = project.updatedAt instanceof Date ? project.updatedAt : new Date(project.updatedAt);
    const isOpen = project.status === "OPEN" || project.status === "EVALUATING";
    const isAccepted = project.status === "ACCEPTED";

    for (const tag of uniqueTags) {
      let bucket = bySlug.get(tag);
      if (!bucket) {
        bucket = {
          totalSpecs: 0,
          openSpecs: 0,
          acceptedSpecs: 0,
          totalVotes: 0,
          totalSolutions: 0,
          latestUpdatedAt: updatedAt,
          coTags: new Map(),
        };
        bySlug.set(tag, bucket);
      }
      bucket.totalSpecs += 1;
      if (isOpen) bucket.openSpecs += 1;
      if (isAccepted) bucket.acceptedSpecs += 1;
      bucket.totalVotes += project.voteCount;
      bucket.totalSolutions += project.solutionCount ?? 0;
      if (updatedAt.getTime() > bucket.latestUpdatedAt.getTime()) {
        bucket.latestUpdatedAt = updatedAt;
      }
      for (const other of uniqueTags) {
        if (other === tag) continue;
        bucket.coTags.set(other, (bucket.coTags.get(other) ?? 0) + 1);
      }
    }
  }

  const results: QualifiedTopicSummary[] = [];
  for (const [slug, bucket] of bySlug) {
    const meta = describeTopic(slug, appName);
    const relatedTopics = Array.from(bucket.coTags.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 6)
      .map(([tag]) => tag);
    const qualified =
      bucket.totalSpecs >= minSpecs && bucket.openSpecs + bucket.acceptedSpecs >= 1;
    results.push({
      slug,
      label: meta.label,
      description: meta.description,
      totalSpecs: bucket.totalSpecs,
      openSpecs: bucket.openSpecs,
      acceptedSpecs: bucket.acceptedSpecs,
      totalVotes: bucket.totalVotes,
      totalSolutions: bucket.totalSolutions,
      latestUpdatedAt: bucket.latestUpdatedAt,
      relatedTopics,
      qualified,
    });
  }

  return results.sort(
    (a, b) =>
      b.totalSpecs - a.totalSpecs ||
      b.totalVotes - a.totalVotes ||
      a.slug.localeCompare(b.slug),
  );
}

export function selectQualifiedTopics(
  projects: readonly TopicProjectSummary[],
  appName: string,
  minSpecs = TOPIC_MIN_PUBLIC_SPECS,
): QualifiedTopicSummary[] {
  return aggregateTopics(projects, appName, minSpecs).filter((t) => t.qualified);
}
