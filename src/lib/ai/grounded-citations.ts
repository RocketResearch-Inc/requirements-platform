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

function byteBoundaries(text: string) {
  const positions = new Map([[0, 0]]);
  let bytes = 0;
  let chars = 0;
  for (const ch of text) {
    const point = ch.codePointAt(0)!;
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4;
    chars += ch.length;
    positions.set(bytes, chars);
  }
  return positions;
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
  const positions = byteBoundaries(text);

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

    if (typeof support.endIndex === "number") {
      start = positions.get(support.startIndex ?? 0) ?? -1;
      end = positions.get(support.endIndex) ?? -1;
    }

    // A stale or invalid offset must never move attribution to a different claim.
    if (support.text?.trim() && (start < 0 || end <= start || text.slice(start, end) !== support.text)) {
      start = text.indexOf(support.text);
      if (start < 0 || start !== text.lastIndexOf(support.text)) continue;
      end = start + support.text.length;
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

export interface GroundedReviewRequirementInput {
  key: string;
  title: string;
  priority: "MUST_HAVE" | "NICE_TO_HAVE";
}

export type GroundedClaimStatus = "Met" | "Partial" | "Unmet" | "Unknown";

export interface ReviewedGroundedRequirement {
  requirementKey: string;
  specPriority: "MUST" | "NICE" | null;
  specTitle: string | null;
  claimedStatus: GroundedClaimStatus;
  reviewedStatus: GroundedClaimStatus;
  downgraded: boolean;
  sourceIndices: number[];
  explanation: string;
  warnings: string[];
}

export interface ReviewedGroundedProduct {
  productName: string;
  rawHeading: string;
  planAndPrice: string | null;
  handsOnCheck: string | null;
  productWarnings: string[];
  requirements: ReviewedGroundedRequirement[];
}

export interface GroundedDiscoveryReview {
  products: ReviewedGroundedProduct[];
  downgradedCount: number;
  hygieneWarningCount: number;
}

const SPECULATIVE_PUBLISHER_REGEX =
  /\s*\((?:by\s+)?[^)]*(?:\/|or\s+official|possibly|likely|uncertain|unknown\s+(?:developer|publisher))[^)]*\)\s*$/i;
const MALFORMED_BRACKET_REGEX = /\[(?![\d]+\])[^\]]{2,40}\]/g;

function normalizeClaimStatus(raw: string): GroundedClaimStatus {
  const lower = raw.trim().toLowerCase();
  if (lower === "met") return "Met";
  if (lower === "partial") return "Partial";
  if (lower === "unmet") return "Unmet";
  return "Unknown";
}

function buildLineCitations(
  layout: GroundedCitationLayout,
): Array<{ text: string; sourceIndices: number[] }> {
  const lines: Array<{ text: string; sourceIndices: number[] }> = [{ text: "", sourceIndices: [] }];
  for (const run of layout.runs) {
    const parts = run.text.split(/\r?\n/);
    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        lines.push({ text: "", sourceIndices: [] });
      }
      const current = lines[lines.length - 1];
      current.text += parts[i];
      if (i === parts.length - 1 && run.sourceIndices.length > 0) {
        for (const idx of run.sourceIndices) {
          if (!current.sourceIndices.includes(idx)) current.sourceIndices.push(idx);
        }
      }
    }
  }
  for (const line of lines) {
    line.sourceIndices.sort((a, b) => a - b);
  }
  return lines;
}

function reviewRequirementClaim(params: {
  req: GroundedReviewRequirementInput | undefined;
  claimedStatus: GroundedClaimStatus;
  rawParenthetical: string | null;
  explanation: string;
  sourceIndices: number[];
}): { reviewedStatus: GroundedClaimStatus; warnings: string[] } {
  const { req, claimedStatus, rawParenthetical, explanation, sourceIndices } = params;
  const warnings: string[] = [];
  let reviewedStatus: GroundedClaimStatus = claimedStatus;

  if (
    rawParenthetical &&
    !/^(?:MUST|NICE|MUST_HAVE|NICE_TO_HAVE)$/i.test(rawParenthetical.trim())
  ) {
    warnings.push(
      `Model put "${rawParenthetical.trim()}" in the priority slot; bound to spec priority instead.`,
    );
  }

  const malformed = explanation.match(MALFORMED_BRACKET_REGEX);
  if (malformed && malformed.length > 0) {
    warnings.push(`Ignored malformed non-source reference ${malformed[0]}.`);
  }

  const reqText = (req?.title ?? "").toLowerCase();
  const expText = explanation.toLowerCase();

  // 1. Any decisive Met/Unmet claim without an attached Google Search citation stays Unknown.
  if ((claimedStatus === "Met" || claimedStatus === "Unmet") && sourceIndices.length === 0) {
    reviewedStatus = "Unknown";
    warnings.push("No direct Google Search source attached — treat as Unknown until verified.");
    return { reviewedStatus, warnings };
  }

  if (claimedStatus === "Met") {
    // 2. Subjective UX & hardware benchmark criteria cannot be settled from marketing copy or GPU mentions.
    const asksPerformanceOrSubjective =
      /\b(startup|launch\s+(?:time|speed)|low[- ]?latency|latency|responsiveness|fast\s+startup|uncluttered|clean\s+ui|drawing\s+feel)\b/i.test(
        reqText,
      );
    if (asksPerformanceOrSubjective) {
      reviewedStatus = "Unknown";
      warnings.push(
        "Startup speed, latency, and UI feel require hands-on testing on target hardware (GPU/marketing mentions do not prove them).",
      );
    }

    // 3. Strict AI / telemetry / tracking exclusions cannot pass from silence, offline claims, or store summaries.
    const asksStrictExclusion =
      /\b(no\s+(?:generative\s+)?ai|ai[- ]free|zero[- ]ai|no\s+telemetry|usage\s+tracking|no\s+tracking)\b/i.test(
        reqText,
      );
    if (asksStrictExclusion) {
      const hasExplicitZeroPolicy =
        /\b(?:explicitly\s+(?:states?|confirms?|declares?)\s+(?:no|zero)|zero\s+telemetry\s+policy|strictly\s+no\s+(?:generative\s+)?ai\s+(?:policy|statement))\b/i.test(
          expText,
        );
      if (!hasExplicitZeroPolicy) {
        reviewedStatus = "Unknown";
        warnings.push(
          "Local-first claims or general store listings do not prove strict absence of AI features or telemetry — verify vendor policy directly.",
        );
      }
    }

    // 4. Bidirectional import + export or lossless round-trip cannot pass from export-only or format-list text.
    const asksBidirectional =
      /\b(?:import\s+(?:and|&|\/)\s+export|export\s+(?:and|&|\/)\s+import|round[- ]?trip|lossless|reopen\s+.*without\s+flattening)\b/i.test(
        reqText,
      );
    if (asksBidirectional) {
      const mentionsExport = /\bexports?\b/i.test(expText);
      const mentionsImport = /\b(?:imports?|opens?|opening|round[- ]?trip|reopen)\b/i.test(expText);
      const mentionsLosslessProof = /\b(?:verified\s+lossless|tested\s+round[- ]?trip)\b/i.test(expText);
      if (mentionsExport && !mentionsImport) {
        reviewedStatus = "Unknown";
        warnings.push(
          "Cited text establishes export only — bidirectional import/export is not proven.",
        );
      } else if (/\b(?:lossless|without\s+flattening|round[- ]?trip)\b/i.test(reqText) && !mentionsLosslessProof) {
        reviewedStatus = "Unknown";
        warnings.push(
          "Format listing or native saving alone does not prove lossless round-trip fidelity — verify on a real sample file.",
        );
      }
    }

    // 5. Compound requirements: check that secondary decisive clauses are actually addressed.
    if (/\bundo\s*\/?\s*redo\b/i.test(reqText) && !/\bundo\b/i.test(expText)) {
      reviewedStatus = "Unknown";
      warnings.push("Explanation omits undo/redo — compound requirement is not fully established.");
    }
    if (/\bpressure\b/i.test(reqText) && !/\bpressure\b/i.test(expText)) {
      reviewedStatus = "Unknown";
      warnings.push("Explanation mentions stylus/Pencil without establishing pressure sensitivity.");
    }
  } else if (claimedStatus === "Unknown") {
    if (/\b(?:cannot\s+directly\s+open|does\s+not\s+support|explicitly\s+excludes?|not\s+supported)\b/i.test(expText)) {
      warnings.push(
        "Explanation describes a direct limitation — verify whether conversion is acceptable or treat as Unmet.",
      );
    }
  }

  return { reviewedStatus, warnings };
}

/**
 * Runs a deterministic, $0-cost post-processing review over a Gemini Grounded
 * discovery answer while keeping the original provider text and Google Search
 * citations completely intact.
 */
export function reviewGroundedDiscoveryAnswer(
  answer: Pick<GroundedAnswerData, "text" | "sources" | "supports">,
  requirements: readonly GroundedReviewRequirementInput[] = [],
): GroundedDiscoveryReview {
  const layout = buildGroundedCitationLayout(answer);
  const lines = buildLineCitations(layout);
  const reqMap = new Map(requirements.map((r) => [r.key.toUpperCase(), r]));

  const products: ReviewedGroundedProduct[] = [];
  let current: ReviewedGroundedProduct | null = null;
  let downgradedCount = 0;
  let hygieneWarningCount = 0;

  for (const line of lines) {
    const trimmed = line.text.trim();
    if (!trimmed) continue;

    // Plan & Price line
    const planMatch = trimmed.match(/^(?:Plan\s*&\s*Price:\s*)+(.+)$/i);
    if (planMatch) {
      if (!current) continue;
      const duplicated = /^Plan\s*&\s*Price:\s*Plan\s*&\s*Price:/i.test(trimmed);
      const cleanedPlan = planMatch[1].trim();
      current.planAndPrice = cleanedPlan;
      if (duplicated) {
        current.productWarnings.push("Normalized duplicated 'Plan & Price:' heading from raw output.");
        hygieneWarningCount += 1;
      }
      continue;
    }

    // Hands-on check line
    const handsOnMatch = trimmed.match(/^Still\s+needs\s+hands-on\s+check:\s*(.+)$/i);
    if (handsOnMatch) {
      if (current) current.handsOnCheck = handsOnMatch[1].trim();
      continue;
    }

    // Requirement line: "- REQ-1 (MUST): Met - reason..." or "- REQ-4 (Met): Met. reason..."
    const reqMatch = trimmed.match(
      /^[-*•]?\s*(REQ-\d+)\s*(?:\(([^)]+)\))?\s*:\s*(Met|Partial|Unmet|Unknown)\b[\s.:–—-]*(.*)$/i,
    );
    if (reqMatch && current) {
      const reqKey = reqMatch[1].toUpperCase();
      const rawParen = reqMatch[2] ?? null;
      const claimedStatus = normalizeClaimStatus(reqMatch[3]);
      const explanation = reqMatch[4].trim();
      const specReq = reqMap.get(reqKey);
      const { reviewedStatus, warnings } = reviewRequirementClaim({
        req: specReq,
        claimedStatus,
        rawParenthetical: rawParen,
        explanation,
        sourceIndices: line.sourceIndices,
      });
      const downgraded = reviewedStatus !== claimedStatus;
      if (downgraded) downgradedCount += 1;
      hygieneWarningCount += warnings.length;
      current.requirements.push({
        requirementKey: reqKey,
        specPriority: specReq ? (specReq.priority === "MUST_HAVE" ? "MUST" : "NICE") : null,
        specTitle: specReq?.title ?? null,
        claimedStatus,
        reviewedStatus,
        downgraded,
        sourceIndices: line.sourceIndices,
        explanation,
        warnings,
      });
      continue;
    }

    // Otherwise, treat a concise standalone heading as a new product block if it looks like a product title
    // (short line without leading dash/bullet and not a boilerplate intro).
    const looksLikeHeading =
      trimmed.length >= 2 &&
      trimmed.length <= 120 &&
      !/^[-*•]/.test(trimmed) &&
      !/^(?:Discovery summary|Note:|Sources:)/i.test(trimmed) &&
      !/[.!?]$/.test(trimmed);
    if (looksLikeHeading) {
      const hasSpeculativePublisher = SPECULATIVE_PUBLISHER_REGEX.test(trimmed);
      const cleanName = hasSpeculativePublisher
        ? trimmed.replace(SPECULATIVE_PUBLISHER_REGEX, "").trim()
        : trimmed;
      const productWarnings: string[] = [];
      if (hasSpeculativePublisher) {
        productWarnings.push(
          "Suppressed speculative publisher guess — verify official developer on the vendor site or app store.",
        );
        hygieneWarningCount += 1;
      }
      current = {
        productName: cleanName || trimmed,
        rawHeading: trimmed,
        planAndPrice: null,
        handsOnCheck: null,
        productWarnings,
        requirements: [],
      };
      products.push(current);
    }
  }

  return {
    products: products.filter((p) => p.requirements.length > 0 || p.planAndPrice !== null),
    downgradedCount,
    hygieneWarningCount,
  };
}
