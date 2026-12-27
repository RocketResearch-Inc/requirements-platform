/**
 * Pure Markdown spec exporter for AI coding agents (Claude Code, Codex, Cursor, etc.).
 * Produces clean, deterministic, self-contained Markdown prompts from a project spec.
 */

export interface SpecMarkdownRequirement {
  title: string;
  details?: string | null;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
}

export interface SpecMarkdownInput {
  appName: string;
  title: string;
  description: string;
  deliverable: string;
  status: string;
  visibility: "PUBLIC" | "PRIVATE";
  tags: readonly string[];
  requirements: readonly SpecMarkdownRequirement[];
  projectUrl?: string | null;
}

export function formatProjectSpecMarkdown(input: SpecMarkdownInput): string {
  const mustHaves = input.requirements.filter((r) => r.priority === "MUST_HAVE");
  const niceToHaves = input.requirements.filter((r) => r.priority === "NICE_TO_HAVE");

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
  lines.push(`> ${metaParts.join(" · ")}`, "");

  lines.push("## Problem Context & Description", "", input.description.trim(), "");

  lines.push("## Must-Have Requirements", "");
  if (mustHaves.length === 0) {
    lines.push("- _(None specified)_");
  } else {
    for (const req of mustHaves) {
      const details = req.details?.trim();
      lines.push(details ? `- [ ] **${req.title.trim()}** — ${details}` : `- [ ] **${req.title.trim()}**`);
    }
  }
  lines.push("");

  if (niceToHaves.length > 0) {
    lines.push("## Nice-to-Have Requirements", "");
    for (const req of niceToHaves) {
      const details = req.details?.trim();
      lines.push(details ? `- [ ] **${req.title.trim()}** — ${details}` : `- [ ] **${req.title.trim()}**`);
    }
    lines.push("");
  }

  lines.push("## Desired Deliverable", "", input.deliverable.trim(), "");
  lines.push(
    "---",
    `Exported from ${input.appName}. Implement all Must-Have requirements cleanly and verify each criterion against the spec before proposing a solution.`,
  );

  return lines.join("\n");
}
