import test from "node:test";
import assert from "node:assert/strict";
import { extractAskQuestions } from "../src/ask-question.ts";

test("ask_question input yields question text only", () => {
  assert.deepEqual(extractAskQuestions({ question: "One?", options: [{ label: "A", description: "d" }] }), ["One?"]);
  assert.deepEqual(extractAskQuestions({ questions: [{ question: "Two?", options: [] }, "Three?"] }), ["Two?", "Three?"]);
  assert.deepEqual(extractAskQuestions({ question: "  " }), []);
  assert.deepEqual(extractAskQuestions(null), []);
});
