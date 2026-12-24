import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { freshDefaultConfig, saveConfig, type PiZonosConfig } from "../src/config.ts";
import { ExtensionController } from "../src/controller.ts";
import type { CaptureMessage } from "../src/response-capture.ts";
import type { SynthesisResult } from "../src/zonos/types.ts";

const ctx = {
  hasUI: false,
  ui: { setStatus: () => {}, notify: () => {} },
} as unknown as ExtensionContext;

function assistant(content: unknown[], stopReason = "stop"): CaptureMessage {
  return { role: "assistant", content, stopReason };
}

function result(): SynthesisResult {
  const wav = Buffer.alloc(44 + 88200 * 2);
  wav.write("RIFF", 0);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.write("data", 36);
  wav.writeUInt32LE(88200 * 2, 40);
  wav.writeUInt32LE(wav.length - 8, 4);
  return { wav, transport: "http", warnings: [] };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for controller speech");
}

async function harness(mode: PiZonosConfig["response"]["mode"]) {
  const directory = await mkdtemp(join(process.cwd(), ".test-tmp-"));
  const previous = process.env.PI_ZONOS3_TTS_CONFIG;
  const path = join(directory, "settings.json");
  process.env.PI_ZONOS3_TTS_CONFIG = path;
  const config = freshDefaultConfig();
  config.enabled = true;
  config.response.mode = mode;
  config.response.closeSentences = false;
  config.response.tailSilenceMs = 0;
  config.playback.command = "/bin/cat";
  config.playback.args = ["/dev/null"];
  config.playback.onNewResponse = "enqueue";
  saveConfig(config, path);
  const controller = new ExtensionController();
  const spoken: string[] = [];
  controller.client.synthesize = async (text) => {
    spoken.push(text);
    return result();
  };
  return {
    controller,
    spoken,
    async dispose() {
      controller.shutdown(ctx);
      if (previous === undefined) delete process.env.PI_ZONOS3_TTS_CONFIG;
      else process.env.PI_ZONOS3_TTS_CONFIG = previous;
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("controller speaks only the final text after the complete event sequence", async () => {
  const { controller, spoken, dispose } = await harness("final-block");
  try {
    controller.agentStart(ctx);
    controller.agentEnd([
      assistant([{ type: "thinking", thinking: "private" }, { type: "text", text: "Tool preamble" }], "toolUse"),
      { role: "toolResult", content: [{ type: "text", text: "private output" }] },
      assistant([{ type: "thinking", thinking: "private" }, { type: "text", text: "Final response." }]),
    ], ctx);
    controller.agentSettled(false, ctx);
    await waitFor(() => spoken.length === 1 && controller.queue.snapshot.state === "idle" && !controller.queue.snapshot.activeJob);
    assert.deepEqual(spoken, ["Final response."]);
    controller.agentSettled(true, ctx);
    assert.deepEqual(spoken, ["Final response."]);
  } finally {
    await dispose();
  }
});

test("controller all-text mode speaks each completed text block before inference ends", async () => {
  const { controller, spoken, dispose } = await harness("all-text");
  try {
    controller.agentStart(ctx);
    controller.messageStart({ message: assistant([], "pending") }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: "private" } }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "First insight." } }, ctx);
    await waitFor(() => spoken.length === 1 && !controller.queue.snapshot.activeJob);
    assert.deepEqual(spoken, ["First insight."]);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "First insight." } }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "thinking_end", contentIndex: 2, content: "more private" } }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_end", contentIndex: 3, content: "Second insight." } }, ctx);
    controller.messageEnd(assistant([
      { type: "thinking", thinking: "private" },
      { type: "text", text: "First insight." },
      { type: "thinking", thinking: "more private" },
      { type: "text", text: "Second insight." },
      { type: "toolCall", name: "bash", arguments: {} },
    ], "toolUse"), ctx);
    controller.agentSettled(false, ctx);
    await waitFor(() => spoken.length === 2 && controller.queue.snapshot.state === "idle" && !controller.queue.snapshot.activeJob);
    assert.deepEqual(spoken, ["First insight.", "Second insight."]);
  } finally {
    await dispose();
  }
});

test("controller all-text mode falls back to message_end when text_end is unavailable", async () => {
  const { controller, spoken, dispose } = await harness("all-text");
  try {
    controller.agentStart(ctx);
    controller.messageStart({ message: assistant([], "pending") }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Preamble" } }, ctx);
    controller.messageEnd(assistant([{ type: "thinking", thinking: "private" }, { type: "text", text: "Preamble" }], "toolUse"), ctx);
    controller.agentSettled(false, ctx);
    await waitFor(() => spoken.length === 1 && controller.queue.snapshot.state === "idle" && !controller.queue.snapshot.activeJob);
    assert.deepEqual(spoken, ["Preamble"]);
  } finally {
    await dispose();
  }
});

test("live blocks queue without interrupting each other under the interrupt policy", async () => {
  const { controller, spoken, dispose } = await harness("all-text");
  try {
    controller.config.playback.onNewResponse = "interrupt";
    controller.agentStart(ctx);
    controller.messageStart({ message: assistant([], "pending") }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "One" } }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_end", contentIndex: 1, content: "Two" } }, ctx);
    controller.messageUpdate({ assistantMessageEvent: { type: "text_end", contentIndex: 2, content: "Three" } }, ctx);
    controller.agentSettled(false, ctx);
    await waitFor(() => spoken.length === 3 && controller.queue.snapshot.state === "idle" && !controller.queue.snapshot.activeJob);
    assert.deepEqual(spoken, ["One", "Two", "Three"]);
  } finally {
    await dispose();
  }
});

test("ask_question prompts are spoken, options and other tool calls are not", async () => {
  const { controller, spoken, dispose } = await harness("final-block");
  try {
    controller.toolCall({ toolName: "ask_question", input: { question: "Which deck?", options: [{ label: "Alpha" }] } }, ctx);
    controller.toolCall({ toolName: "ask_question", input: { questions: [{ question: "First?" }, { question: "Second?" }] } }, ctx);
    controller.toolCall({ toolName: "bash", input: { command: "ls" } }, ctx);
    controller.toolCall({ toolName: "ask_question", input: { question: "   " } }, ctx);
    await waitFor(() => spoken.length === 2 && controller.queue.snapshot.state === "idle" && !controller.queue.snapshot.activeJob);
    assert.deepEqual(spoken, ["Which deck?", "First?\nSecond?"]);

    controller.config.response.speakQuestions = false;
    controller.toolCall({ toolName: "ask_question", input: { question: "Silent?" } }, ctx);
    controller.config.response.speakQuestions = true;
    controller.config.enabled = false;
    controller.toolCall({ toolName: "ask_question", input: { question: "Disabled?" } }, ctx);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(spoken.length, 2);
  } finally {
    await dispose();
  }
});
