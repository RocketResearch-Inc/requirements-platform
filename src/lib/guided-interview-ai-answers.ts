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
  cleanToolName,
  MAX_TOOL_NAME_LENGTH,
  parseExistingToolsList,
  type GuidedInterviewAnswers,
  type PricingConstraintMode,
} from "./guided-interview.ts";

export interface AiQuestionAnswerState {
  selectedValues: string[];
  // Restore an appended field only if it has not been edited in a later step.
  single?: { applied: string; previous: string; previousMode?: PricingConstraintMode };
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

const singleFields = {
  platform: "platformContext",
  users: "targetUsers",
  deliverable: "deliverableFormat",
  pricing: "pricingPreference",
} as const;
type Target = Pick<AdaptiveInterviewQuestion, "targetField">;

function selectedList(answers: GuidedInterviewAnswers, target: Target["targetField"]) {
  switch (target) {
    case "triedTools": return parseExistingToolsList(answers.existingToolsRaw);
    case "shortcomings": return answers.existingShortcomings.split(/\r?\n/).filter(s => s.trim());
    case "capabilities": return answers.confirmedCapabilities;
    case "constraints": return answers.confirmedConstraints;
    default: return [];
  }
}

function withList(answers: GuidedInterviewAnswers, target: Target["targetField"], values: string[]) {
  switch (target) {
    case "triedTools": return { ...answers, existingToolsRaw: values.join(", ") };
    case "shortcomings": return { ...answers, existingShortcomings: values.join("\n") };
    case "capabilities": return { ...answers, confirmedCapabilities: values };
    case "constraints": return { ...answers, confirmedConstraints: values };
    default: return answers;
  }
}

function contains(list: string[], value: string) {
  return list.some(x => normalizeKey(x) === normalizeKey(value));
}

// Questions own only their own additions. A later manual edit takes precedence.
export function currentAiQuestionState(
  answers: GuidedInterviewAnswers, question: Target, state: AiQuestionAnswerState,
): AiQuestionAnswerState {
  const target = question.targetField;
  if (!state.selectedValues.length) return state;
  if (target in singleFields) {
    const field = singleFields[target as keyof typeof singleFields];
    return state.single?.applied === answers[field] ? state : createEmptyAiQuestionState();
  }
  const actual = selectedList(answers, target);
  const selectedValues = state.selectedValues.filter(v => contains(actual, v));
  return selectedValues.length === state.selectedValues.length
    ? state : { ...state, selectedValues, lastEffect: null };
}

export function applyAiQuestionValue(params: {
  answers: GuidedInterviewAnswers;
  question: Pick<AdaptiveInterviewQuestion, "targetField" | "selectionMode">;
  state: AiQuestionAnswerState;
  value: string;
  conflictResolution?: ConflictResolution;
  // Edit one item at a time so punctuation within a requirement remains intact.
  editing?: string;
}): ApplyAiAnswerResult {
  const { answers, question, conflictResolution, editing } = params;
  const state = currentAiQuestionState(answers, question, params.state);
  const target = question.targetField;
  const destinationLabel = AI_TARGET_FIELD_LABELS[target];
  const value = params.value.trim();
  function unchanged(message: string): ApplyAiAnswerResult {
    return { status: "applied", nextAnswers: answers, nextState: { ...state, lastEffect: message } };
  }
  if (editing && !contains(state.selectedValues, editing)) {
    return unchanged("The original answer changed. Select it again before editing.");
  }
  if (value.length < (target === "capabilities" || target === "constraints" ? 3 : 2)) {
    return unchanged("Please enter a longer answer.");
  }
  if (target in singleFields) {
    const field = singleFields[target as keyof typeof singleFields];
    const pricing = target === "pricing";
    const { cleanText, mode } = pricing ? inferPricingModeFromText(value) : { cleanText: value, mode: "" as const };
    if (!cleanText) return unchanged("Enter the amount or pricing preference.");
    if (!editing && contains(state.selectedValues, value)) {
      return { status: "applied", ...clearAiQuestionAnswer({ answers, question, state }) };
    }
    const current = answers[field];
    if (current.trim() && !state.single && !conflictResolution) {
      return { status: "conflict", existingValue: current, incomingValue: value, destinationLabel };
    }
    const previous = state.single?.previous ?? (conflictResolution === "append" ? current : "");
    const previousMode = state.single?.previousMode ?? (previous ? answers.pricingMode : "");
    const applied = previous ? previous + "; " + cleanText : cleanText;
    return {
      status: "applied",
      nextAnswers: {
        ...answers, [field]: applied,
        ...(pricing ? { pricingMode: mode || (editing ? answers.pricingMode : previousMode) } : {}),
      },
      nextState: {
        selectedValues: [value], skipped: false, single: { applied, previous, previousMode },
        lastEffect: "Updated " + destinationLabel + " to “" + applied + "”",
      },
    };
  }

  const list = selectedList(answers, target);
  const remove = editing ?? (contains(state.selectedValues, value) ? value : undefined);
  const keep = (v: string) => !remove || normalizeKey(v) !== normalizeKey(remove);
  const remaining = list.filter(keep);
  const tools = target === "triedTools";
  const incoming = tools ? parseExistingToolsList(value) : [value];
  if (tools) {
    const entries = value.split(/[,;\n]+/).filter(s => s.trim());
    if (!entries.length || entries.length > 8 || entries.some(item => !cleanToolName(item))) {
      return unchanged(`Enter up to eight tool names, each 2–${MAX_TOOL_NAME_LENGTH} characters.`);
    }
  }
  const additions = remove && !editing ? [] : incoming.filter(v => !contains(remaining, v));
  if (!additions.length && (!remove || editing)) return unchanged("Already recorded in your interview.");
  if (tools && remaining.length + additions.length > 8) return unchanged("Only eight tools can be listed.");
  const insert = (items: string[]) => {
    const at = remove ? items.findIndex(v => !keep(v)) : items.length;
    const result = items.filter(keep);
    result.splice(at, 0, ...additions);
    return result;
  };
  const selectedValues = insert(state.selectedValues);
  return {
    status: "applied", nextAnswers: withList(answers, target, insert(list)),
    nextState: { selectedValues, skipped: false, lastEffect: "Updated " + destinationLabel },
  };
}

export function clearAiQuestionAnswer(params: {
  answers: GuidedInterviewAnswers;
  question: Target;
  state: AiQuestionAnswerState;
}): { nextAnswers: GuidedInterviewAnswers; nextState: AiQuestionAnswerState } {
  const { answers, question } = params;
  const state = currentAiQuestionState(answers, question, params.state);
  const target = question.targetField;
  let nextAnswers = answers;
  if (state.single && target in singleFields) {
    const field = singleFields[target as keyof typeof singleFields];
    nextAnswers = { ...answers, [field]: state.single.previous };
    if (target === "pricing") nextAnswers.pricingMode = state.single.previousMode ?? "";
  } else if (state.selectedValues.length) {
    const remaining = selectedList(answers, target).filter(v => !contains(state.selectedValues, v));
    nextAnswers = withList(answers, target, remaining);
  }
  return {
    nextAnswers,
    nextState: { ...createEmptyAiQuestionState(), lastEffect: "Cleared " + AI_TARGET_FIELD_LABELS[target] },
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
  return contains(currentAiQuestionState(answers, question, state).selectedValues, chip);
}
