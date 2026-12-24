import test from "node:test";
import assert from "node:assert/strict";
import { ResponseCapture, type CaptureMessage } from "../src/response-capture.ts";

function assistant(content: unknown[], stopReason = "stop"): CaptureMessage {
  return { role: "assistant", content, stopReason };
}

const text = (value: string) => ({ type: "text", text: value });
const thinking = (value: string) => ({ type: "thinking", thinking: value });
const toolCall = { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "secret" } };

test("final modes exclude reasoning, tool calls, and tool results", () => {
  const capture = new ResponseCapture();
  capture.startRun();
  capture.capture([
    assistant([thinking("private reasoning"), text("I will check."), toolCall], "toolUse"),
    { role: "toolResult", content: [text("private tool output")] },
    assistant([thinking("more private reasoning"), text("First final block."), thinking("hidden"), text("Last final block.")]),
  ]);
  assert.equal(capture.extract("final-block", false), "Last final block.");
  assert.equal(capture.extract("final-message", false), "First final block.\n\nLast final block.");
  assert.equal(capture.extract("since-last-tool", false), "First final block.\n\nLast final block.");
});

test("a new low-level run replaces retry and follow-up captures", () => {
  const capture = new ResponseCapture();
  capture.startRun();
  capture.capture([assistant([text("Old response")])]);
  capture.startRun();
  capture.capture([assistant([text("New response")])]);
  assert.equal(capture.extract("final-block", false), "New response");
  capture.clear();
  assert.equal(capture.extract("final-block", false), "");
});

test("error, truncated, empty, and historical responses remain silent by default", () => {
  const capture = new ResponseCapture();
  assert.equal(capture.extract("final-block", false), "");
  capture.startRun();
  capture.capture([assistant([text("Partial")], "length")]);
  assert.equal(capture.extract("final-block", false), "");
  assert.equal(capture.extract("final-block", true), "Partial");
  capture.capture([assistant([text("Failed")], "error")]);
  assert.equal(capture.extract("final-block", true), "");
  capture.capture([assistant([thinking("reasoning only")], "stop")]);
  assert.equal(capture.extract("final-block", true), "");
});

test("all-text streams eligible assistant text once and ignores other roles", () => {
  const capture = new ResponseCapture();
  capture.startRun();
  const message = assistant([thinking("hidden"), text("Visible"), toolCall, text("Also visible")], "toolUse");
  assert.equal(capture.extractStreaming(message, false), "Visible\n\nAlso visible");
  assert.equal(capture.extractStreaming(message, false), null);
  assert.equal(capture.extractStreaming({ role: "toolResult", content: [text("hidden")] }, false), null);
  assert.equal(capture.extractStreaming(assistant([text("failed")], "error"), false), null);
});

test("live text_end blocks are deduped, exclude thinking, and reset per assistant message", () => {
  const capture = new ResponseCapture();
  capture.startRun();
  capture.startAssistantMessage();
  assert.equal(capture.hasLiveTextEnd, false);
  assert.equal(capture.extractTextEndBlock({ assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "private" } }), null);
  assert.equal(capture.extractTextEndBlock({ assistantMessageEvent: { type: "text_end", contentIndex: 1, content: " First insight. " } }), "First insight.");
  assert.equal(capture.hasLiveTextEnd, true);
  assert.equal(capture.extractTextEndBlock({ assistantMessageEvent: { type: "text_end", contentIndex: 1, content: " First insight. " } }), null);
  assert.equal(capture.extractTextEndBlock({ assistantMessageEvent: { type: "text_end", contentIndex: 3, content: "Second insight." } }), "Second insight.");
  capture.startAssistantMessage();
  assert.equal(capture.extractTextEndBlock({ assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "First insight." } }), "First insight.");
  capture.startRun();
  assert.equal(capture.hasLiveTextEnd, false);
});
