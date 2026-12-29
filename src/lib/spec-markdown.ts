/**
 * Pure Markdown & portable JSON spec exporter for AI coding agents
 * (Claude Code, Codex, Cursor, alignment tools, CI scripts, etc.).
 * Produces clean, deterministic, self-contained specs with stable REQ-N keys.
 */

export interface SpecMarkdownRequirement {
  id?: string;
  order?: number;
  title: string;
  details?: string | null;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
}

export interface SpecMarkdownInput {
  appName: string;
  slug?: string;
  title: string;
  description: string;
  deliverable: string;
  acceptanceChecks?: string | null;
  status: string;
  visibility: "PUBLIC" | "PRIVATE";
  tags: readonly string[];
  requirements: readonly SpecMarkdownRequirement[];
  projectUrl?: string | null;
  specJsonUrl?: string | null;
}

export interface PortableSpecRequirement {
  key: string;
  id: string | null;
  order: number;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
  title: string;
  details: string | null;
}

export interface PortableSpecDocument {
  schemaVersion: "getreqs.spec.v1";
  source: string;
  slug: string;
  url: string | null;
  title: string;
  status: string;
  visibility: "PUBLIC" | "PRIVATE";
  tags: string[];
  description: string;
  deliverable: string;
  acceptanceChecks?: string | null;
  requirements: PortableSpecRequirement[];
  coverageImportSchema: {
    schemaVersion: "getreqs.coverage.v1";
    responses: Array<{
      requirement: string;
      requirementItemId?: string;
      title: string;
      status: "MET" | "PARTIAL" | "PROPOSED";
      notes: string;
    }>;
  };
}

export function formatRequirementKey(index: number): string {
  return `REQ-${index + 1}`;
}

export function buildPortableSpecDocument(
  input: SpecMarkdownInput & { slug: string },
): PortableSpecDocument {
  const requirements: PortableSpecRequirement[] = input.requirements.map((req, index) => ({
    key: formatRequirementKey(index),
    id: req.id ?? null,
    order: typeof req.order === "number" ? req.order : index,
    priority: req.priority,
    title: req.title.trim(),
    details: req.details?.trim() || null,
  }));

  return {
    schemaVersion: "getreqs.spec.v1",
    source: input.appName,
    slug: input.slug,
    url: input.visibility === "PUBLIC" ? (input.projectUrl ?? null) : null,
    title: input.title.trim(),
    status: input.status,
    visibility: input.visibility,
    tags: [...input.tags],
    description: input.description.trim(),
    deliverable: input.deliverable.trim(),
    ...(input.acceptanceChecks?.trim() ? { acceptanceChecks: input.acceptanceChecks.trim() } : {}),
    requirements,
    coverageImportSchema: {
      schemaVersion: "getreqs.coverage.v1",
      responses: requirements.map((req) => ({
        requirement: req.key,
        ...(req.id ? { requirementItemId: req.id } : {}),
        title: req.title,
        status: "PROPOSED",
        notes: "",
      })),
    },
  };
}

export function formatProjectSpecMarkdown(input: SpecMarkdownInput): string {
  const indexed = input.requirements.map((req, index) => ({
    ...req,
    key: formatRequirementKey(index),
  }));
  const mustHaves = indexed.filter((r) => r.priority === "MUST_HAVE");
  const niceToHaves = indexed.filter((r) => r.priority === "NICE_TO_HAVE");

  const lines: string[] = [
    `# ${input.title.trim()}`,
    "",
  ];

  const metaParts: string[] = [`Status: ${input.status}`];
  if (input.visibility === "PRIVATE") {
    metaParts.push("Visibility: Private");
  }
  if (input.tags.length > 0) {
    metaParts.push(`Tags: ${input.tags.map((t) => `#${t}`).join(", ")}`);
  }
  if (input.projectUrl && input.visibility === "PUBLIC") {
    metaParts.push(`Source: ${input.projectUrl}`);
  }
  if (input.specJsonUrl && input.visibility === "PUBLIC") {
    metaParts.push(`Spec JSON: ${input.specJsonUrl}`);
  }
  lines.push(`> ${metaParts.join(" · ")}`, "");

  lines.push("## Problem Context & Description", "", input.description.trim(), "");

  lines.push("## Must-Have Requirements", "");
  if (mustHaves.length === 0) {
    lines.push("- _(None specified)_");
  } else {
    for (const req of mustHaves) {
      const details = req.details?.trim();
      lines.push(
        details
          ? `- [ ] **${req.title.trim()}** — ${details} \`[${req.key}]\``
          : `- [ ] **${req.title.trim()}** \`[${req.key}]\``,
      );
    }
  }
  lines.push("");

  if (niceToHaves.length > 0) {
    lines.push("## Nice-to-Have Requirements", "");
    for (const req of niceToHaves) {
      const details = req.details?.trim();
      lines.push(
        details
          ? `- [ ] **${req.title.trim()}** — ${details} \`[${req.key}]\``
          : `- [ ] **${req.title.trim()}** \`[${req.key}]\``,
      );
    }
    lines.push("");
  }

  lines.push("## Desired Deliverable", "", input.deliverable.trim(), "");
  if (input.acceptanceChecks?.trim()) {
    lines.push("## Acceptance Verification Checks (Run Locally / CI)", "", "```text", input.acceptanceChecks.trim(), "```", "");
  }
  lines.push(
    "---",
    `Exported from ${input.appName}. Implement all Must-Have requirements cleanly and verify each criterion against the spec (referencing \`REQ-1\`, \`REQ-2\`, etc.) before proposing a solution.`,
  );

  return lines.join("\n");
}
