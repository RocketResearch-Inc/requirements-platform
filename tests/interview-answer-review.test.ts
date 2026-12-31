import { strict as assert } from "node:assert";
import { test } from "node:test";
import { createInitialInterviewAnswers, synthesizeInterviewSpec } from "../src/lib/guided-interview.ts";
import { applyAiQuestionValue as apply, clearAiQuestionAnswer, createEmptyAiQuestionState, toggleSkipAiQuestion } from "../src/lib/guided-interview-ai-answers.ts";
import { parseAdaptiveInterviewQuestions } from "../src/lib/ai/discovery-providers.ts";
import { buildGroundedCitationLayout } from "../src/lib/ai/grounded-citations.ts";

test("pricing confirmation keeps the original mode and skip restores the previous budget", () => {
  const answers = { ...createInitialInterviewAnswers(), pricingPreference: "$20 per year", pricingMode: "target" as const };
  const question = { targetField: "pricing", selectionMode: "single" } as const;
  const input = { answers, question, state: createEmptyAiQuestionState(), value: "Free (hard ceiling)" };
  const conflict = apply(input);
  assert.equal(conflict.status, "conflict");
  for (const conflictResolution of ["append", "replace"] as const) {
    const result = apply({ ...input, value: conflict.incomingValue, conflictResolution });
    assert.equal(result.status, "applied");
    assert.equal(result.nextAnswers.pricingMode, "ceiling");
    if (conflictResolution === "append") {
      const skipped = toggleSkipAiQuestion({ answers: result.nextAnswers, state: result.nextState, question });
      assert.deepEqual(skipped.nextAnswers, answers);
    }
  }
});

test("clearing appended text leaves unrelated wording and subsequent manual changes intact", () => {
  const answers = { ...createInitialInterviewAnswers(), platformContext: "Linux; Windows", targetUsers: "Teams", deliverableFormat: "App" };
  for (const targetField of ["platform", "users", "deliverable"] as const) {
    const question = { targetField, selectionMode: "single" } as const;
    const result = apply({ answers, question, state: createEmptyAiQuestionState(), value: "Extra detail", conflictResolution: "append" });
    assert.equal(result.status, "applied");
    const params = { answers: result.nextAnswers, question, state: result.nextState };
    assert.deepEqual(clearAiQuestionAnswer(params).nextAnswers, answers);
    assert.deepEqual(toggleSkipAiQuestion(params).nextAnswers, answers);
    const manual = { ...answers, targetUsers: "Updated", platformContext: "Updated", deliverableFormat: "Updated" };
    assert.deepEqual(clearAiQuestionAnswer({ ...params, answers: manual }).nextAnswers, manual);
  }
});

test("editing one capability replaces only that criterion in the export", () => {
  const question = { targetField: "capabilities", selectionMode: "multi" } as const;
  let answers = { ...createInitialInterviewAnswers(), confirmedCapabilities: ["Offline editing"] };
  let state = createEmptyAiQuestionState();
  for (const [value, editing] of [["Export PNG"], ["Adjust size, angle and color"], ["Export SVG", "Export PNG"]]) {
    const result = apply({ answers, question, state, value, editing });
    assert.equal(result.status, "applied");
    answers = result.nextAnswers;
    state = result.nextState;
  }
  assert.deepEqual(synthesizeInterviewSpec(answers).draft.requirements.map(r => r.title),
    ["Offline editing", "Export SVG", "Adjust size, angle and color"]);
  assert.deepEqual(clearAiQuestionAnswer({ answers, state, question }).nextAnswers.confirmedCapabilities, ["Offline editing"]);
});

test("pasted tools clear individually without removing an earlier tool", () => {
  const question = { targetField: "triedTools", selectionMode: "multi" } as const;
  const answers = { ...createInitialInterviewAnswers(), existingToolsRaw: "First" };
  const result = apply({ answers, question, state: createEmptyAiQuestionState(), value: "First, Second, Third" });
  assert.equal(result.status, "applied");
  assert.deepEqual(result.nextState.selectedValues, ["Second", "Third"]);
  assert.deepEqual(clearAiQuestionAnswer({ answers: result.nextAnswers, state: result.nextState, question }).nextAnswers, answers);
});

test("ambiguous destinations cannot create requirements and field behavior determines selection mode", () => {
  const question = "Which tools did you try?";
  const result = parseAdaptiveInterviewQuestions({ questions: [
    { question, targetField: "unknown" }, { question, targetField: "triedTools", selectionMode: "single" },
  ] });
  assert.deepEqual(result.map(q => q.selectionMode), ["multi"]);
});

test("misaligned or ambiguous evidence is never attached to another claim", () => {
  const answer = { text: "🖋 First. Second. Second.", sources: [{ uri: "https://example.org", title: "Example" }] };
  for (const segment of [{ endIndex: 999 }, { endIndex: 2 }, { endIndex: 5, text: "Second." }]) {
    assert.equal(buildGroundedCitationLayout({ ...answer, supports: [{ ...segment, sourceIndices: [0] }] }).groundedRunCount, 0);
  }
});

test("every offered tool chip can be added and cleared without truncation or splitting", () => {
  const [question] = parseAdaptiveInterviewQuestions({questions: [{
    question: "Which tools have you tried?", targetField: "triedTools",
    suggestedChips: ["A".repeat(64), "One, Two", "1Password", "7-Zip", "B".repeat(60), "AI"],
  }]});
  assert.deepEqual(question.suggestedChips, ["1Password", "7-Zip", "B".repeat(60), "AI"]);
  const answers = createInitialInterviewAnswers();
  for (const value of question.suggestedChips) {
    const result = apply({answers, question, value, state: createEmptyAiQuestionState()});
    assert.equal(result.status, "applied");
    assert.equal(result.nextAnswers.existingToolsRaw, value);
    assert.deepEqual(clearAiQuestionAnswer({answers: result.nextAnswers, state: result.nextState, question}).nextAnswers, answers);
  }
  const invalid = apply({answers, question, value: "Good, " + "C".repeat(61), state: createEmptyAiQuestionState()});
  assert.equal(invalid.status, "applied");
  assert.equal(invalid.nextAnswers.existingToolsRaw, "");
});
