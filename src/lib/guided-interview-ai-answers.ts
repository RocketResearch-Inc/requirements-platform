/**
 * Pure, deterministic state transitions for Adaptive AI Interview questions.
 * Ensures every AI question has a visible current answer, accessible toggle/
 * custom-text/skip/edit/clear controls, explicit routing to spec fields,
 * conflict confirmation before overwriting prior text, and live spec-change
 * feedback—with zero extra model calls.
 */

import type {
  AdaptiveInterviewQuestion,
  AdaptiveInterviewTargetField,
} from "./ai/discovery-providers.ts";
import {
  parseExistingToolsList,
  type GuidedInterviewAnswers,
  type PricingConstraintMode,
} from "./guided-interview.ts";

export interface AiQuestionAnswerState {
  selectedValues: string[];
  skipped: boolean;
  lastEffect: string | null;
}

export function createEmptyAiQuestionState(): AiQuestionAnswerState {
  return {
    selectedValues: [],
    skipped: false,
    lastEffect: null,
  };
}

export const AI_TARGET_FIELD_LABELS: Record<AdaptiveInterviewTargetField, string> = {
  platform: "Platform & Input",
  pricing: "Budget & Pricing",
  triedTools: "Tried Tools",
  shortcomings: "Why Prior Tools Fell Short",
  users: "Intended Users",
  capabilities: "Must-Have Capabilities",
  constraints: "Must-Have Constraints",
  deliverable: "Expected Deliverable",
};

export type ConflictResolution = "replace" | "append";

export type ApplyAiAnswerResult =
  | {
      status: "conflict";
      existingValue: string;
      incomingValue: string;
      destinationLabel: string;
    }
  | {
      status: "applied";
      nextAnswers: GuidedInterviewAnswers;
      nextState: AiQuestionAnswerState;
    };

function normalizeKey(s: string): string {
  return s.trim().toLowerCase();
}

function inferPricingModeFromText(value: string): { cleanText: string; mode: PricingConstraintMode } {
  const trimmed = value.trim().replace(/\.+$/, "");
  if (/\(hard ceiling\)|hard ceiling|max(?:imum)?\b|do not exceed/i.test(trimmed)) {
    return {
      cleanText: trimmed.replace(/\s*\(hard ceiling\)\s*/gi, "").trim(),
      mode: "ceiling",
    };
  }
  if (/\(target\)|target\b|ideally|around|about/i.test(trimmed)) {
    return {
      cleanText: trimmed.replace(/\s*\(target\)\s*/gi, "").trim(),
      mode: "target",
    };
  }
  return { cleanText: trimmed, mode: "" };
}

function removeFromLines(raw: string, value: string): string {
  const key = normalizeKey(value);
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && normalizeKey(line) !== key)
    .join("\n");
}

function addToLines(raw: string, value: string): string {
  const trimmed = value.trim();
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.some((line) => normalizeKey(line) === normalizeKey(trimmed))) {
    return lines.join("\n");
  }
  return [...lines, trimmed].join("\n");
}

function removeFromStringList(list: readonly string[], value: string): string[] {
  const key = normalizeKey(value);
  return list.filter((item) => normalizeKey(item) !== key);
}

function addToStringList(list: readonly string[], value: string): string[] {
  const trimmed = value.trim();
  if (trimmed.length < 2) return [...list];
  const key = normalizeKey(trimmed);
  if (list.some((item) => normalizeKey(item) === key)) return [...list];
  return [...list, trimmed];
}

function removeFromTools(raw: string, toolName: string): string {
  const key = normalizeKey(toolName);
  return parseExistingToolsList(raw)
    .filter((t) => normalizeKey(t) !== key)
    .join(", ");
}

function addToTools(raw: string, toolName: string): string {
  const cleaned = toolName.trim();
  if (cleaned.length < 2) return raw;
  const existing = parseExistingToolsList(raw);
  const incoming = parseExistingToolsList(cleaned);
  const merged = [...existing];
  for (const item of incoming) {
    if (!merged.some((t) => normalizeKey(t) === normalizeKey(item))) {
      merged.push(item);
    }
  }
  return merged.join(", ");
}

function applySingleTextField(params: {
  answers: GuidedInterviewAnswers;
  field: "platformContext" | "targetUsers" | "deliverableFormat";
  destinationLabel: string;
  state: AiQuestionAnswerState;
  value: string;
  conflictResolution?: ConflictResolution;
}): ApplyAiAnswerResult {
  const { answers, field, destinationLabel, state, value, conflictResolution } = params;
  const trimmed = value.trim();
  const currentText = answers[field].trim();
  const alreadySelected = state.selectedValues.some((v) => normalizeKey(v) === normalizeKey(trimmed));

  // Second tap on the active single-select value toggles it off cleanly.
  if (alreadySelected) {
    const remaining =
      normalizeKey(currentText) === normalizeKey(trimmed)
        ? ""
        : currentText
            .split(/\s*;\s*/)
            .filter((part) => normalizeKey(part) !== normalizeKey(trimmed))
            .join("; ");
    return {
      status: "applied",
      nextAnswers: { ...answers, [field]: remaining },
      nextState: {
        selectedValues: [],
        skipped: false,
        lastEffect: `Cleared ${destinationLabel}`,
      },
    };
  }

  // Detect conflicting prior user text that wasn't set by this question.
  const priorOwnedByQuestion = state.selectedValues.some(
    (v) => normalizeKey(v) === normalizeKey(currentText),
  );
  if (currentText.length > 0 && !priorOwnedByQuestion && !conflictResolution) {
    return {
      status: "conflict",
      existingValue: currentText,
      incomingValue: trimmed,
      destinationLabel,
    };
  }

  const nextValue =
    conflictResolution === "append" && currentText.length > 0
      ? `${currentText}; ${trimmed}`
      : trimmed;

  return {
    status: "applied",
    nextAnswers: { ...answers, [field]: nextValue },
    nextState: {
      selectedValues: [trimmed],
      skipped: false,
      lastEffect:
        conflictResolution === "append"
          ? `Appended to ${destinationLabel}`
          : `Set ${destinationLabel} to "${trimmed}"`,
    },
  };
}

export function applyAiQuestionValue(params: {
  answers: GuidedInterviewAnswers;
  question: Pick<AdaptiveInterviewQuestion, "targetField" | "selectionMode">;
  state: AiQuestionAnswerState;
  value: string;
  conflictResolution?: ConflictResolution;
}): ApplyAiAnswerResult {
  const { answers, question, state, conflictResolution } = params;
  const trimmed = params.value.trim();
  if (trimmed.length < 2) {
    return { status: "applied", nextAnswers: answers, nextState: state };
  }

  const destinationLabel = AI_TARGET_FIELD_LABELS[question.targetField];

  switch (question.targetField) {
    case "platform":
      return applySingleTextField({
        answers,
        field: "platformContext",
        destinationLabel,
        state,
        value: trimmed,
        conflictResolution,
      });

    case "users":
      return applySingleTextField({
        answers,
        field: "targetUsers",
        destinationLabel,
        state,
        value: trimmed,
        conflictResolution,
      });

    case "deliverable":
      return applySingleTextField({
        answers,
        field: "deliverableFormat",
        destinationLabel,
        state,
        value: trimmed,
        conflictResolution,
      });

    case "pricing": {
      const { cleanText, mode } = inferPricingModeFromText(trimmed);
      const currentText = answers.pricingPreference.trim();
      const alreadySelected = state.selectedValues.some(
        (v) => normalizeKey(v) === normalizeKey(trimmed) || normalizeKey(v) === normalizeKey(cleanText),
      );
      if (alreadySelected) {
        return {
          status: "applied",
          nextAnswers: {
            ...answers,
            pricingPreference: "",
            pricingMode: "",
          },
          nextState: {
            selectedValues: [],
            skipped: false,
            lastEffect: `Cleared ${destinationLabel}`,
          },
        };
      }
      const priorOwned = state.selectedValues.some(
        (v) =>
          normalizeKey(v) === normalizeKey(currentText) ||
          normalizeKey(inferPricingModeFromText(v).cleanText) === normalizeKey(currentText),
      );
      if (currentText.length > 0 && !priorOwned && !conflictResolution) {
        return {
          status: "conflict",
          existingValue: currentText,
          incomingValue: cleanText,
          destinationLabel,
        };
      }
      const nextPricing =
        conflictResolution === "append" && currentText.length > 0
          ? `${currentText}; ${cleanText}`
          : cleanText;
      const nextMode: PricingConstraintMode = mode || answers.pricingMode;
      return {
        status: "applied",
        nextAnswers: {
          ...answers,
          pricingPreference: nextPricing,
          pricingMode: nextMode,
        },
        nextState: {
          selectedValues: [trimmed],
          skipped: false,
          lastEffect: `Set ${destinationLabel}: "${nextPricing}"${nextMode ? ` (${nextMode})` : ""}`,
        },
      };
    }

    case "triedTools": {
      const alreadySelected = state.selectedValues.some(
        (v) => normalizeKey(v) === normalizeKey(trimmed),
      );
      if (alreadySelected) {
        const nextRaw = removeFromTools(answers.existingToolsRaw, trimmed);
        const remainingCount = parseExistingToolsList(nextRaw).length;
        return {
          status: "applied",
          nextAnswers: { ...answers, existingToolsRaw: nextRaw },
          nextState: {
            selectedValues: state.selectedValues.filter(
              (v) => normalizeKey(v) !== normalizeKey(trimmed),
            ),
            skipped: false,
            lastEffect: `Removed "${trimmed}" from ${destinationLabel} (${remainingCount} listed)`,
          },
        };
      }
      const nextRaw = addToTools(answers.existingToolsRaw, trimmed);
      const count = parseExistingToolsList(nextRaw).length;
      return {
        status: "applied",
        nextAnswers: { ...answers, existingToolsRaw: nextRaw },
        nextState: {
          selectedValues: addToStringList(state.selectedValues, trimmed),
          skipped: false,
          lastEffect: `Added to ${destinationLabel} (${count} listed; shortcomings untouched)`,
        },
      };
    }

    case "shortcomings": {
      const alreadySelected = state.selectedValues.some(
        (v) => normalizeKey(v) === normalizeKey(trimmed),
      );
      if (alreadySelected) {
        return {
          status: "applied",
          nextAnswers: {
            ...answers,
            existingShortcomings: removeFromLines(answers.existingShortcomings, trimmed),
          },
          nextState: {
            selectedValues: state.selectedValues.filter(
              (v) => normalizeKey(v) !== normalizeKey(trimmed),
            ),
            skipped: false,
            lastEffect: `Removed from ${destinationLabel}`,
          },
        };
      }
      return {
        status: "applied",
        nextAnswers: {
          ...answers,
          existingShortcomings: addToLines(answers.existingShortcomings, trimmed),
        },
        nextState: {
          selectedValues: addToStringList(state.selectedValues, trimmed),
          skipped: false,
          lastEffect: `Added to ${destinationLabel}`,
        },
      };
    }

    case "constraints": {
      const alreadySelected = answers.confirmedConstraints.some(
        (v) => normalizeKey(v) === normalizeKey(trimmed),
      );
      if (alreadySelected) {
        const nextList = removeFromStringList(answers.confirmedConstraints, trimmed);
        return {
          status: "applied",
          nextAnswers: { ...answers, confirmedConstraints: nextList },
          nextState: {
            selectedValues: state.selectedValues.filter(
              (v) => normalizeKey(v) !== normalizeKey(trimmed),
            ),
            skipped: false,
            lastEffect: `Removed from ${destinationLabel} (${nextList.length} confirmed)`,
          },
        };
      }
      const nextList = addToStringList(answers.confirmedConstraints, trimmed);
      return {
        status: "applied",
        nextAnswers: { ...answers, confirmedConstraints: nextList },
        nextState: {
          selectedValues: addToStringList(state.selectedValues, trimmed),
          skipped: false,
          lastEffect: `Added to ${destinationLabel} (${nextList.length} confirmed)`,
        },
      };
    }

    case "capabilities":
    default: {
      const alreadySelected = answers.confirmedCapabilities.some(
        (v) => normalizeKey(v) === normalizeKey(trimmed),
      );
      if (alreadySelected) {
        const nextList = removeFromStringList(answers.confirmedCapabilities, trimmed);
        return {
          status: "applied",
          nextAnswers: { ...answers, confirmedCapabilities: nextList },
          nextState: {
            selectedValues: state.selectedValues.filter(
              (v) => normalizeKey(v) !== normalizeKey(trimmed),
            ),
            skipped: false,
            lastEffect: `Removed from ${destinationLabel} (${nextList.length} confirmed)`,
          },
        };
      }
      const nextList = addToStringList(answers.confirmedCapabilities, trimmed);
      return {
        status: "applied",
        nextAnswers: { ...answers, confirmedCapabilities: nextList },
        nextState: {
          selectedValues: addToStringList(state.selectedValues, trimmed),
          skipped: false,
          lastEffect: `Added to ${destinationLabel} (${nextList.length} confirmed)`,
        },
      };
    }
  }
}

export function clearAiQuestionAnswer(params: {
  answers: GuidedInterviewAnswers;
  question: Pick<AdaptiveInterviewQuestion, "targetField">;
  state: AiQuestionAnswerState;
}): { nextAnswers: GuidedInterviewAnswers; nextState: AiQuestionAnswerState } {
  const { answers, question, state } = params;
  const valuesToRemove = state.selectedValues;
  let nextAnswers = { ...answers };

  for (const val of valuesToRemove) {
    switch (question.targetField) {
      case "platform":
        if (normalizeKey(nextAnswers.platformContext) === normalizeKey(val)) {
          nextAnswers = { ...nextAnswers, platformContext: "" };
        }
        break;
      case "users":
        if (normalizeKey(nextAnswers.targetUsers) === normalizeKey(val)) {
          nextAnswers = { ...nextAnswers, targetUsers: "" };
        }
        break;
      case "deliverable":
        if (normalizeKey(nextAnswers.deliverableFormat) === normalizeKey(val)) {
          nextAnswers = { ...nextAnswers, deliverableFormat: "" };
        }
        break;
      case "pricing": {
        const clean = inferPricingModeFromText(val).cleanText;
        if (
          normalizeKey(nextAnswers.pricingPreference) === normalizeKey(val) ||
          normalizeKey(nextAnswers.pricingPreference) === normalizeKey(clean)
        ) {
          nextAnswers = { ...nextAnswers, pricingPreference: "", pricingMode: "" };
        }
        break;
      }
      case "triedTools":
        nextAnswers = {
          ...nextAnswers,
          existingToolsRaw: removeFromTools(nextAnswers.existingToolsRaw, val),
        };
        break;
      case "shortcomings":
        nextAnswers = {
          ...nextAnswers,
          existingShortcomings: removeFromLines(nextAnswers.existingShortcomings, val),
        };
        break;
      case "constraints":
        nextAnswers = {
          ...nextAnswers,
          confirmedConstraints: removeFromStringList(nextAnswers.confirmedConstraints, val),
        };
        break;
      case "capabilities":
        nextAnswers = {
          ...nextAnswers,
          confirmedCapabilities: removeFromStringList(nextAnswers.confirmedCapabilities, val),
        };
        break;
    }
  }

  return {
    nextAnswers,
    nextState: {
      selectedValues: [],
      skipped: false,
      lastEffect: `Cleared ${AI_TARGET_FIELD_LABELS[question.targetField]}`,
    },
  };
}

export function toggleSkipAiQuestion(params: {
  answers: GuidedInterviewAnswers;
  question: Pick<AdaptiveInterviewQuestion, "targetField">;
  state: AiQuestionAnswerState;
}): { nextAnswers: GuidedInterviewAnswers; nextState: AiQuestionAnswerState } {
  const { answers, question, state } = params;
  if (state.skipped) {
    return {
      nextAnswers: answers,
      nextState: { ...state, skipped: false, lastEffect: null },
    };
  }
  const cleared = clearAiQuestionAnswer({ answers, question, state });
  return {
    nextAnswers: cleared.nextAnswers,
    nextState: {
      selectedValues: [],
      skipped: true,
      lastEffect: "Marked as Skipped / Unsure (nothing added to spec)",
    },
  };
}

export function isAiChipSelected(
  answers: GuidedInterviewAnswers,
  question: Pick<AdaptiveInterviewQuestion, "targetField">,
  state: AiQuestionAnswerState,
  chip: string,
): boolean {
  const key = normalizeKey(chip);
  if (state.selectedValues.some((v) => normalizeKey(v) === key)) return true;
  switch (question.targetField) {
    case "capabilities":
      return answers.confirmedCapabilities.some((v) => normalizeKey(v) === key);
    case "constraints":
      return answers.confirmedConstraints.some((v) => normalizeKey(v) === key);
    case "triedTools":
      return parseExistingToolsList(answers.existingToolsRaw).some((v) => normalizeKey(v) === key);
    case "platform":
      return normalizeKey(answers.platformContext) === key;
    case "users":
      return normalizeKey(answers.targetUsers) === key;
    case "deliverable":
      return normalizeKey(answers.deliverableFormat) === key;
    case "pricing": {
      const clean = inferPricingModeFromText(chip).cleanText;
      return (
        normalizeKey(answers.pricingPreference) === key ||
        normalizeKey(answers.pricingPreference) === normalizeKey(clean)
      );
    }
    case "shortcomings":
      return answers.existingShortcomings
        .split(/\r?\n/)
        .some((line) => normalizeKey(line) === key);
  }
}
