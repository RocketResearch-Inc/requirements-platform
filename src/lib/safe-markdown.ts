/**
 * Zero-dependency, XSS-safe Markdown block & inline parser for project specs,
 * requirement details, deliverables, and solution summaries/approaches.
 *
 * Security invariants:
 * - Never outputs raw HTML; callers render structured AST nodes as React elements.
 * - Links are strictly restricted to http:// and https:// URLs.
 * - Bounded input length and linear single-pass scanning prevent ReDoS.
 */

export type InlineToken =
  | { kind: "text"; text: string }
  | { kind: "strong"; text: string }
  | { kind: "em"; text: string }
  | { kind: "code"; text: string }
  | { kind: "link"; label: string; href: string };

export type MarkdownBlock =
  | { kind: "heading"; level: 2 | 3; tokens: InlineToken[] }
  | { kind: "paragraph"; tokens: InlineToken[] }
  | { kind: "ul"; items: InlineToken[][] }
  | { kind: "ol"; items: InlineToken[][] }
  | { kind: "blockquote"; tokens: InlineToken[] }
  | { kind: "code"; lang: string; code: string };

const MAX_INPUT_CHARS = 24_000;

export function isSafeHttpUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseInlineMarkdown(input: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  let i = 0;
  let plain = "";

  const flushPlain = () => {
    if (plain) {
      tokens.push({ kind: "text", text: plain });
      plain = "";
    }
  };

  while (i < input.length) {
    // Inline code: `code`
    if (input[i] === "`") {
      const end = input.indexOf("`", i + 1);
      if (end > i + 1) {
        flushPlain();
        tokens.push({ kind: "code", text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Markdown link: [label](https://...)
    if (input[i] === "[") {
      const closeBracket = input.indexOf("]", i + 1);
      if (closeBracket > i + 1 && input[closeBracket + 1] === "(") {
        const closeParen = input.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          const label = input.slice(i + 1, closeBracket).trim();
          const href = input.slice(closeBracket + 2, closeParen).trim();
          if (label && isSafeHttpUrl(href)) {
            flushPlain();
            tokens.push({ kind: "link", label, href });
            i = closeParen + 1;
            continue;
          }
        }
      }
    }

    // Bold: **text**
    if (input[i] === "*" && input[i + 1] === "*") {
      const end = input.indexOf("**", i + 2);
      if (end > i + 2) {
        flushPlain();
        tokens.push({ kind: "strong", text: input.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
    }

    // Italic: *text* (only when not adjacent to whitespace on inner edges)
    if (input[i] === "*" && input[i + 1] !== "*" && input[i + 1] !== " ") {
      const end = input.indexOf("*", i + 1);
      if (end > i + 1 && input[end - 1] !== " ") {
        flushPlain();
        tokens.push({ kind: "em", text: input.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    // Bare autolink: https://...
    if (
      (input.startsWith("https://", i) || input.startsWith("http://", i)) &&
      (i === 0 || /[\s(]/.test(input[i - 1]))
    ) {
      let end = i;
      while (end < input.length && !/[\s<>()[\]"']/.test(input[end])) {
        end += 1;
      }
      let candidate = input.slice(i, end);
      while (candidate.length > 0 && /[.,;:!?]$/.test(candidate)) {
        candidate = candidate.slice(0, -1);
        end -= 1;
      }
      if (isSafeHttpUrl(candidate)) {
        flushPlain();
        tokens.push({ kind: "link", label: candidate, href: candidate });
        i = end;
        continue;
      }
    }

    plain += input[i];
    i += 1;
  }

  flushPlain();
  return tokens;
}

export function parseSafeMarkdown(raw: string): MarkdownBlock[] {
  const source = raw.slice(0, MAX_INPUT_CHARS).replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith("```")) {
      const lang = trimmed.slice(3).trim().replace(/[^a-z0-9_+-]/gi, "").slice(0, 24);
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith("```")) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
      continue;
    }

    // Headings (# / ## / ### -> rendered as h2 or h3 to keep page h1 unique)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = headingMatch[1].length <= 2 ? 2 : 3;
      blocks.push({ kind: "heading", level, tokens: parseInlineMarkdown(headingMatch[2].trim()) });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith(">")) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
        i += 1;
      }
      blocks.push({ kind: "blockquote", tokens: parseInlineMarkdown(quoteLines.join(" ").trim()) });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push(parseInlineMarkdown(lines[i].trim().replace(/^[-*+]\s+/, "")));
        i += 1;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: InlineToken[][] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(parseInlineMarkdown(lines[i].trim().replace(/^\d+\.\s+/, "")));
        i += 1;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    // Paragraph (join contiguous non-structural lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trim().startsWith("```") &&
      !/^#{1,3}\s+/.test(lines[i].trim()) &&
      !lines[i].trim().startsWith(">") &&
      !/^[-*+]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    if (paraLines.length > 0) {
      blocks.push({ kind: "paragraph", tokens: parseInlineMarkdown(paraLines.join(" ")) });
    }
  }

  return blocks;
}
