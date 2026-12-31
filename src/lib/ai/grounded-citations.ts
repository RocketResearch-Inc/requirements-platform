/**
 * Pure, browser-safe helpers for rendering inline Google Search grounding
 * citations (`groundingSupports`) and formatting a single user-initiated copy
 * of a displayed grounded result with its attributed source URLs.
 */

export interface GroundedSourceLink {
  uri: string;
  title: string;
}

export interface GroundedSupportSegment {
  startIndex?: number;
  endIndex?: number;
  text?: string;
  sourceIndices: number[];
}

export interface GroundedAnswerData {
  text: string;
  sources: GroundedSourceLink[];
  suggestions: string;
  supports?: GroundedSupportSegment[];
}

export interface GroundedTextRun {
  text: string;
  sourceIndices: number[];
}

export interface GroundedCitationLayout {
  runs: GroundedTextRun[];
  groundedRunCount: number;
  ungroundedRunCount: number;
  usedSourceIndices: number[];
}

function utf8ByteIndexToCharIndex(text: string, byteOffset: number): number {
  if (byteOffset <= 0) return 0;
  const encoder = new TextEncoder();
  let bytes = 0;
  let charIdx = 0;
  for (const ch of text) {
    const chBytes = encoder.encode(ch).length;
    if (bytes + chBytes > byteOffset) break;
    bytes += chBytes;
    charIdx += ch.length;
    if (bytes === byteOffset) break;
  }
  return charIdx;
}

interface ResolvedSpan {
  start: number;
  end: number;
  sourceIndices: number[];
}

/**
 * Resolves `groundingSupports` segments into clean, non-overlapping text runs
 * so each grounded claim links directly to its specific supporting source(s),
 * while ungrounded text stays visibly unattributed.
 */
export function buildGroundedCitationLayout(
  answer: Pick<GroundedAnswerData, "text" | "sources" | "supports">,
): GroundedCitationLayout {
  const text = answer.text;
  const sourceCount = answer.sources.length;
  const rawSupports = answer.supports ?? [];

  if (!text) {
    return { runs: [], groundedRunCount: 0, ungroundedRunCount: 0, usedSourceIndices: [] };
  }

  const resolved: ResolvedSpan[] = [];
  let searchCursor = 0;

  for (const support of rawSupports) {
    const validIndices = Array.from(
      new Set(
        support.sourceIndices.filter(
          (i) => Number.isInteger(i) && i >= 0 && i < sourceCount,
        ),
      ),
    ).sort((a, b) => a - b);
    if (validIndices.length === 0) continue;

    let start = -1;
    let end = -1;

    if (
      typeof support.endIndex === "number" &&
      Number.isInteger(support.endIndex) &&
      support.endIndex > 0
    ) {
      const byteStart =
        typeof support.startIndex === "number" &&
        Number.isInteger(support.startIndex) &&
        support.startIndex >= 0
          ? support.startIndex
          : 0;
      if (byteStart < support.endIndex) {
        start = utf8ByteIndexToCharIndex(text, byteStart);
        end = utf8ByteIndexToCharIndex(text, support.endIndex);
      }
    }

    if ((start < 0 || end <= start) && support.text && support.text.trim().length > 0) {
      const idx = text.indexOf(support.text, searchCursor);
      const fallbackIdx = idx >= 0 ? idx : text.indexOf(support.text);
      if (fallbackIdx >= 0) {
        start = fallbackIdx;
        end = fallbackIdx + support.text.length;
        searchCursor = end;
      }
    }

    if (start >= 0 && end > start && end <= text.length) {
      resolved.push({ start, end, sourceIndices: validIndices });
    }
  }

  if (resolved.length === 0) {
    return {
      runs: [{ text, sourceIndices: [] }],
      groundedRunCount: 0,
      ungroundedRunCount: text.trim() ? 1 : 0,
      usedSourceIndices: [],
    };
  }

  // Sort spans by start ascending, then end ascending, and attach citations at each span's end
  // without duplicating or dropping any characters from `text`.
  resolved.sort((a, b) => a.start - b.start || a.end - b.end);

  // Merge spans that share the exact same end position or overlap cleanly by breaking at boundaries.
  const boundaries = new Set<number>([0, text.length]);
  for (const span of resolved) {
    boundaries.add(span.start);
    boundaries.add(span.end);
  }
  const sortedPoints = Array.from(boundaries).sort((a, b) => a - b);

  const runs: GroundedTextRun[] = [];
  const usedSet = new Set<number>();

  for (let i = 0; i < sortedPoints.length - 1; i++) {
    const segStart = sortedPoints[i];
    const segEnd = sortedPoints[i + 1];
    if (segEnd <= segStart) continue;
    const chunk = text.slice(segStart, segEnd);
    // Attach citations on the piece that terminates a support span (avoids repeating [1] mid-sentence).
    const endingSources = new Set<number>();
    let coveredByAny = false;
    for (const span of resolved) {
      if (span.start <= segStart && span.end >= segEnd) {
        coveredByAny = true;
        if (span.end === segEnd) {
          for (const idx of span.sourceIndices) {
            endingSources.add(idx);
            usedSet.add(idx);
          }
        }
      }
    }
    const indices = Array.from(endingSources).sort((a, b) => a - b);
    // Merge adjacent ungrounded runs to keep DOM clean.
    const prev = runs[runs.length - 1];
    if (prev && prev.sourceIndices.length === 0 && indices.length === 0 && !coveredByAny) {
      prev.text += chunk;
    } else {
      runs.push({ text: chunk, sourceIndices: indices });
    }
  }

  let groundedRunCount = 0;
  let ungroundedRunCount = 0;
  for (const run of runs) {
    if (!run.text.trim()) continue;
    if (run.sourceIndices.length > 0) groundedRunCount += 1;
    else ungroundedRunCount += 1;
  }

  return {
    runs,
    groundedRunCount,
    ungroundedRunCount,
    usedSourceIndices: Array.from(usedSet).sort((a, b) => a - b),
  };
}

/**
 * Formats a single displayed grounded discovery result for a user-initiated
 * copy action, preserving inline source numbers and direct source URLs.
 */
export function formatGroundedAnswerForCopy(answer: GroundedAnswerData): string {
  const layout = buildGroundedCitationLayout(answer);
  const body = layout.runs
    .map((run) =>
      run.sourceIndices.length > 0
        ? `${run.text} ${run.sourceIndices.map((i) => `[${i + 1}]`).join("")}`
        : run.text,
    )
    .join("")
    .trim();

  const lines: string[] = [
    "Discovery summary (Gemini with Google Search — unverified leads for personal reference)",
    "Note: Claims with [n] link to a Google Search source below. Uncited text has no direct source link and should be verified hands-on.",
    "",
    body,
  ];

  if (answer.sources.length > 0) {
    lines.push("", "Sources:");
    answer.sources.forEach((src, idx) => {
      lines.push(`[${idx + 1}] ${src.title} — ${src.uri}`);
    });
  }

  return lines.join("\n");
}
