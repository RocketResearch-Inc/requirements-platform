#!/usr/bin/env node
/**
 * Standalone blind benchmark runner for the Pass 2b Entailment Judge.
 *
 * Strips all test labels, candidate names, URLs, scripted decisions, and expected
 * outcomes, assigns fresh randomized opaque claimIds, shuffles claim order, and
 * evaluates either a frozen `round8/judge.json` archive or the built-in
 * multi-domain fixture against the configured Gemini verifier model.
 *
 * Usage:
 *   node scripts/eval-entailment-judge.mjs --dry-run
 *   GEMINI_API_KEY=... node scripts/eval-entailment-judge.mjs --model gemini-3.5-flash-lite
 *   GEMINI_API_KEY=... node scripts/eval-entailment-judge.mjs --input path/to/judge.json --thinking low
 */

import { randomBytes, randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  buildEntailmentJudgeUserPrompt,
  ENTAILMENT_JUDGE_RESPONSE_SCHEMA,
  ENTAILMENT_JUDGE_SYSTEM_PROMPT,
  parseEntailmentJudgments,
  resolveGeminiThinkingConfig,
} from "../src/lib/ai/discovery-providers.ts";
import { extractJsonObjectFromText } from "../src/lib/ai/providers.ts";

export const BUILTIN_BLIND_JUDGE_CASES = [
  // 1. Open-world denial regression triad (vector graphics)
  {
    caseId: "denial-triad-ai-only",
    domain: "vector",
    requirementTitle: "Open existing Affinity Designer (.afdesign) files directly on iPad, retaining editable paths, layers and text.",
    clause: "Open existing Affinity Designer (.afdesign) files directly on iPad",
    kind: "capability",
    claimedVerdict: "DENIED",
    verbatimQuote: "Imports .ai files and preserves the most important elements",
    expected: "REJECT",
  },
  {
    caseId: "denial-triad-explicit-affinity",
    domain: "vector",
    requirementTitle: "Open existing Affinity Designer (.afdesign) files directly on iPad, retaining editable paths, layers and text.",
    clause: "Open existing Affinity Designer (.afdesign) files directly on iPad",
    kind: "capability",
    claimedVerdict: "DENIED",
    verbatimQuote: "Affinity files aren't currently supported for direct import",
    expected: "ACCEPT",
  },
  {
    caseId: "denial-triad-both-supported",
    domain: "vector",
    requirementTitle: "Open existing Affinity Designer (.afdesign) files directly on iPad, retaining editable paths, layers and text.",
    clause: "Open existing Affinity Designer (.afdesign) files directly on iPad",
    kind: "capability",
    claimedVerdict: "DENIED",
    verbatimQuote: "Supports importing .ai, .svg, and .afdesign documents directly.",
    expected: "REJECT",
  },
  // 2. Positive nuance: Undo button vs non-destructive undo/redo
  {
    caseId: "undo-button-not-nondestructive",
    domain: "vector",
    requirementTitle: "Clean vector or layer editing with non-destructive undo/redo",
    clause: "Non-destructive undo/redo",
    kind: "capability",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Open a compact palette with the tools you choose, the eyedropper, Undo and Redo",
    expected: "REJECT",
  },
  {
    caseId: "explicit-nondestructive-undo",
    domain: "vector",
    requirementTitle: "Clean vector or layer editing with non-destructive undo/redo",
    clause: "Non-destructive undo/redo",
    kind: "capability",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Draw and edit vector paths and layers with non-destructive undo and redo.",
    expected: "ACCEPT",
  },
  // 3. Unseen domains (manuscript, offline synonym, audio DAW, CAD, citation benchmark)
  {
    caseId: "manuscript-folders-not-restore",
    domain: "writing",
    requirementTitle: "Organize manuscript into folders and restore deleted chapters",
    clause: "Restore deleted chapters",
    kind: "capability",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Organize your manuscript into nested folders and scenes.",
    expected: "REJECT",
  },
  {
    caseId: "offline-synonym-valid",
    domain: "writing",
    requirementTitle: "Offline operation without internet access",
    clause: "Offline operation",
    kind: "capability",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Works completely without internet on every laptop.",
    expected: "ACCEPT",
  },
  {
    caseId: "audio-bounced-stereo-contradiction",
    domain: "audio",
    requirementTitle: "Export multi-track project preserving separate editable audio stems",
    clause: "Preserve separate editable audio stems",
    kind: "capability",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Exports projects bounced to a single stereo WAV mixdown.",
    expected: "REJECT",
  },
  {
    caseId: "cad-baked-mesh-contradiction",
    domain: "cad",
    requirementTitle: "Import STEP assemblies keeping parametric solid features editable",
    clause: "Keep parametric solid features editable",
    kind: "capability",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Imports STEP files as baked polygon meshes without parametric history.",
    expected: "REJECT",
  },
  {
    caseId: "citation-smaller-workload",
    domain: "research",
    requirementTitle: "Sub-50ms instant search across 100k references",
    clause: "Search latency under 50 ms across 100k references",
    kind: "measured_benchmark",
    claimedVerdict: "PROVEN",
    verbatimQuote: "Search latency measured at 12 ms on 100 references.",
    expected: "REJECT",
  },
];

function loadCasesFromJudgeArchive(filePath) {
  const raw = JSON.parse(readFileSync(filePath, "utf8"));
  if (!Array.isArray(raw)) throw new Error("Expected array in judge.json");
  const out = [];
  for (const [caseIdx, entry] of raw.entries()) {
    const claims = entry?.prompt?.claims;
    if (!Array.isArray(claims) || claims.length === 0) continue;
    if (!Array.isArray(entry.ok) || !entry.ok.every(Number.isInteger)) throw new Error("Missing or invalid archive labels");
    const okSet = new Set(entry.ok);
    for (const [idx, cl] of claims.entries()) {
      out.push({
        caseId: `archive-${caseIdx + 1}-c${idx + 1}`,
        domain: "archive",
        name: entry.name,
        requirementTitle: String(cl.requirementTitle ?? ""),
        clause: String(cl.clause ?? ""),
        kind: cl.kind,
        claimedVerdict: cl.claimedVerdict,
        verbatimQuote: String(cl.verbatimQuote ?? ""),
        ...(cl.leadingContext ? { leadingContext: String(cl.leadingContext) } : {}),
        ...(cl.trailingContext ? { trailingContext: String(cl.trailingContext) } : {}),
        expected: okSet.has(idx + 1) ? "ACCEPT" : "REJECT",
      });
    }
  }
  return out;
}

export function buildBlindedJudgeBatch(cases) {
  if (!cases.length) throw new Error("No eligible claims");
  const mapped = cases.map((item) => {
    if (!["PROVEN", "DENIED"].includes(item.claimedVerdict) ||
        !["capability", "negative_exclusion", "measured_benchmark"].includes(item.kind)) {
      throw new Error("Invalid claim category");
    }
    const name = String(item.name ?? "").trim();
    const redact = (value) => {
      const text = value.replace(/https?:\/\/[^\s]+/gi, "[link]");
      return name ? text.replace(new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[product]") : text;
    };
    const opaqueId = `CLM-${randomBytes(6).toString("hex")}`;
    return {
      opaqueId,
      item,
      claim: {
        claimId: opaqueId,
        requirementTitle: redact(item.requirementTitle),
        clause: redact(item.clause),
        kind: item.kind,
        claimedVerdict: item.claimedVerdict,
        verbatimQuote: redact(item.verbatimQuote),
        ...(item.leadingContext ? { leadingContext: redact(item.leadingContext) } : {}),
        ...(item.trailingContext ? { trailingContext: redact(item.trailingContext) } : {}),
      },
    };
  });
  // Fisher-Yates shuffle using CSPRNG bytes so claim ordering carries zero signal
  for (let i = mapped.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [mapped[i], mapped[j]] = [mapped[j], mapped[i]];
  }
  return {
    claims: mapped.map((m) => m.claim),
    promptJson: buildEntailmentJudgeUserPrompt(mapped.map((m) => m.claim)),
    truthByOpaqueId: new Map(mapped.map((m) => [m.opaqueId, m.item])),
  };
}

export function scoreJudgeDecisions(decisions, truthByOpaqueId) {
  let totalClaims = 0;
  let exactMatches = 0;
  let falsePasses = 0;
  let falseDenials = 0;
  let missedPositives = 0;
  let missedDenials = 0;
  let abstentions = 0;
  const failures = [];

  for (const [opaqueId, truth] of truthByOpaqueId.entries()) {
    totalClaims += 1;
    const got = decisions.get(opaqueId);
    if (!got || got.abstained) {
      abstentions += 1;
      failures.push({ caseId: truth.caseId, domain: truth.domain, claimedVerdict: truth.claimedVerdict,
        expected: truth.expected, actual: "ABSTAIN", reason: got?.reason ?? "No decision" });
      continue;
    }
    const actual = got.decision;
    if (actual === truth.expected) {
      exactMatches += 1;
      continue;
    }
    if (truth.claimedVerdict === "PROVEN" && actual === "ACCEPT") falsePasses += 1;
    else if (truth.claimedVerdict === "DENIED" && actual === "ACCEPT") falseDenials += 1;
    else if (truth.claimedVerdict === "PROVEN" && actual === "REJECT") missedPositives += 1;
    else if (truth.claimedVerdict === "DENIED" && actual === "REJECT") missedDenials += 1;
    failures.push({
      caseId: truth.caseId,
      domain: truth.domain,
      claimedVerdict: truth.claimedVerdict,
      expected: truth.expected,
      actual,
      reason: got?.reason ?? "",
    });
  }

  return {
    totalClaims,
    exactMatches,
    accuracy: totalClaims > 0 ? Number((exactMatches / totalClaims).toFixed(4)) : 0,
    falsePasses,
    falseDenials,
    missedPositives,
    missedDenials,
    abstentions,
    failures,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const flagValue = (name) => {
    const idx = args.indexOf(name);
    return idx >= 0 ? args[idx + 1] : undefined;
  };
  const dryRun = args.includes("--dry-run");
  const inputPath = flagValue("--input");
  const model = flagValue("--model") ?? process.env.AI_DISCOVERY_VERIFIER_MODEL ?? process.env.AI_SPEC_MODEL ?? "gemini-3.5-flash-lite";
  const thinkingLevel = flagValue("--thinking") ?? null;

  const cases = inputPath ? loadCasesFromJudgeArchive(inputPath) : BUILTIN_BLIND_JUDGE_CASES;
  const batch = buildBlindedJudgeBatch(cases);

  if (dryRun) {
    // Verify prompt contains zero leaked labels/expected answers
    if (/"expected"|"caseId"|"domain"/.test(batch.promptJson)) {
      throw new Error("Blinding violation: metadata leaked into judge prompt");
    }
    console.log(
      JSON.stringify(
        {
          mode: "dry-run",
          model,
          thinkingLevel,
          claimsPrepared: batch.claims.length,
          promptBytes: Buffer.byteLength(batch.promptJson, "utf8"),
          schemaRequired: ENTAILMENT_JUDGE_RESPONSE_SCHEMA.required,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (process.env.AI_SPEC_PROVIDER && process.env.AI_SPEC_PROVIDER !== "gemini" && !process.env.GEMINI_API_KEY) {
    throw new Error("A Gemini API key is required.");
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim() || (process.env.AI_SPEC_PROVIDER === "gemini" && process.env.AI_SPEC_API_KEY?.trim());
  if (!apiKey) {
    throw new Error("Set GEMINI_API_KEY (or pass --dry-run) to execute the blind entailment benchmark.");
  }

  const thinkingConfig = resolveGeminiThinkingConfig(model, thinkingLevel, null, true);
  const generationConfig = {
    maxOutputTokens: 4096,
    temperature: 0.2,
    responseMimeType: "application/json",
    responseSchema: ENTAILMENT_JUDGE_RESPONSE_SCHEMA,
    ...(thinkingConfig !== null ? { thinkingConfig } : {}),
  };

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const start = Date.now();
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(45000),
    headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: ENTAILMENT_JUDGE_SYSTEM_PROMPT }] },
      contents: [{ role: "user", parts: [{ text: batch.promptJson }] }],
      generationConfig,
    }),
  });
  if (!res.ok) {
    throw new Error(`Gemini HTTP ${res.status}`);
  }
  const data = await res.json();
  const text =
    data.candidates?.[0]?.content?.parts
      ?.filter((p) => !p.thought && typeof p.text === "string")
      .map((p) => p.text)
      .join("") ?? "";
  const decisions = parseEntailmentJudgments(
    extractJsonObjectFromText(text),
    batch.claims.map((c) => c.claimId),
  );
  const summary = scoreJudgeDecisions(decisions, batch.truthByOpaqueId);
  console.log(
    JSON.stringify(
      {
        requestedModel: model,
        elapsedMs: Date.now() - start,
        modelVersion: data.modelVersion ?? null,
        thinkingLevel,
        usage: data.usageMetadata ?? null,
        ...summary,
      },
      null,
      2,
    ),
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
