import test from "node:test";
import assert from "node:assert/strict";
import { freshDefaultConfig, type PiZonosConfig } from "../src/config.ts";
import { WavPlayback } from "../src/playback.ts";
import { SpeechQueue } from "../src/speech-queue.ts";
import { ZonosClient } from "../src/zonos/client.ts";
import { appendTrailingSilence, prependSilence } from "../src/zonos/wav.ts";
import type { SynthesisResult } from "../src/zonos/types.ts";

function result(text: string): SynthesisResult {
  const data = Buffer.alloc(88200 * 2);
  data.write(text, 0);
  const wav = Buffer.alloc(44 + data.length);
  wav.write("RIFF", 0);
  wav.write("WAVE", 8);
  wav.write("fmt ", 12);
  wav.write("data", 36);
  wav.writeUInt32LE(data.length, 40);
  wav.writeUInt32LE(wav.length - 8, 4);
  data.copy(wav, 44);
  return { wav, transport: "cli", warnings: [] };
}

function playedText(wav: Buffer): string {
  return wav.subarray(44).toString().replace(/^\0+|\0+$/g, "");
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("Timed out waiting for speech queue");
}

function harness(config: PiZonosConfig) {
  config.response.closeSentences = false;
  config.response.tailSilenceMs = 0;
  const client = new ZonosClient();
  const playback = new WavPlayback();
  const queue = new SpeechQueue(() => config, client, playback, {
    onState: () => {}, onWarning: () => {}, onError: () => {},
  });
  return { config, client, playback, queue };
}

test("a late cancelled synthesis cannot play or block a newer response", async () => {
  const { config, client, playback, queue } = harness(freshDefaultConfig());
  config.enabled = true;
  const oldResult = deferred<SynthesisResult>();
  const newResult = deferred<SynthesisResult>();
  const synthesized: string[] = [];
  const played: string[] = [];
  client.synthesize = (text) => {
    synthesized.push(text);
    return text === "old" ? oldResult.promise : newResult.promise;
  };
  playback.play = async (wav) => { played.push(playedText(wav)); };

  queue.speak("old");
  await waitFor(() => synthesized.length === 1);
  queue.speak("new");
  oldResult.resolve(result("old audio"));
  await waitFor(() => synthesized.length === 2);
  newResult.resolve(result("new audio"));
  await waitFor(() => queue.snapshot.state === "idle" && queue.snapshot.pending === 0 && !queue.snapshot.activeJob);
  assert.deepEqual(synthesized, ["old", "new"]);
  assert.deepEqual(played, ["new audio"]);
  queue.dispose();
});

test("enqueue preserves order and finish-response allows only the active job", async () => {
  const { config, client, playback, queue } = harness(freshDefaultConfig());
  config.enabled = true;
  config.playback.onNewResponse = "enqueue";
  const synthesized: string[] = [];
  client.synthesize = async (text) => { synthesized.push(text); return result(text); };
  playback.play = async () => {};
  queue.speak("first");
  queue.speak("second");
  await waitFor(() => synthesized.length === 2 && queue.snapshot.state === "idle" && !queue.snapshot.activeJob);
  assert.deepEqual(synthesized, ["first", "second"]);

  const active = deferred<SynthesisResult>();
  client.synthesize = () => active.promise;
  queue.speak("active");
  await waitFor(() => queue.snapshot.activeJob !== null);
  config.enabled = false;
  queue.finishResponse();
  assert.equal(queue.speak("rejected"), false);
  active.resolve(result("active"));
  await waitFor(() => queue.snapshot.state === "idle" && !queue.snapshot.activeJob);
  queue.dispose();
});

test("trailing silence keeps the WAV header consistent and live enqueue bypasses interrupt", async () => {
  const wav = Buffer.alloc(44 + 8820);
  wav.write("RIFF", 0);
  wav.write("WAVE", 8);
  wav.write("data", 36);
  wav.writeUInt32LE(8820, 40);
  wav.writeUInt32LE(wav.length - 8, 4);
  const padded = appendTrailingSilence(wav, 100);
  assert.equal(padded.length, wav.length + 8820);
  assert.equal(padded.readUInt32LE(40), 17640);
  assert.equal(padded.readUInt32LE(4), padded.length - 8);
  assert.equal(padded.subarray(44 + 8820).every((byte) => byte === 0), true);

  const { config, client, playback, queue } = harness(freshDefaultConfig());
  config.enabled = true;
  const played: string[] = [];
  client.synthesize = async (text) => result(text);
  playback.play = async (audio) => { played.push(playedText(audio)); };
  queue.speak("block one", { enqueue: true });
  queue.speak("block two", { enqueue: true });
  await waitFor(() => played.length === 2 && queue.snapshot.state === "idle" && !queue.snapshot.activeJob);
  assert.deepEqual(played, ["block one", "block two"]);
  queue.dispose();
});

test("played WAVs carry configurable leading silence pre-roll", async () => {
  const { config, client, playback, queue } = harness(freshDefaultConfig());
  config.enabled = true;
  config.response.leadSilenceMs = 200;
  config.response.tailSilenceMs = 0;
  const played: Buffer[] = [];
  client.synthesize = async () => result("ready");
  playback.play = async (audio) => { played.push(audio); };
  queue.speak("ready");
  await waitFor(() => played.length === 1 && queue.snapshot.state === "idle");
  const expected = 44100 * 2 * 0.2;
  assert.equal(played[0].readUInt32LE(40), 88200 * 2 + expected);
  assert.equal(played[0].subarray(44, 44 + expected).every((byte) => byte === 0), true);
  assert.equal(playedText(played[0]), "ready");
  queue.dispose();
});

test("short WAVs are retried and failing short headings merge into the next chunk", async () => {
  const { config, client, playback, queue } = harness(freshDefaultConfig());
  config.enabled = true;
  config.response.closeSentences = true;
  config.response.sectionPauseMs = 350;
  config.response.tailSilenceMs = 0;
  config.zonos.seed = 7;
  const tiny = Buffer.alloc(44 + 6174);
  tiny.write("RIFF", 0);
  tiny.write("WAVE", 8);
  tiny.write("data", 36);
  tiny.writeUInt32LE(6174, 40);
  tiny.writeUInt32LE(tiny.length - 8, 4);
  const synthesized: { text: string; seed: number | null }[] = [];
  const played: Buffer[] = [];
  client.synthesize = async (text, attemptConfig) => {
    synthesized.push({ text, seed: attemptConfig.zonos.seed });
    if (text === "Fix.") return { wav: tiny, transport: "http", warnings: [] };
    if (text === "Root Cause." && attemptConfig.zonos.seed === 7) return { wav: tiny, transport: "http", warnings: [] };
    return result(text);
  };
  playback.play = async (wav) => { played.push(wav); };
  queue.speak("## Root Cause\n\nThe cache is stale\n\n## Fix\n\nClear the cache");
  await waitFor(() => played.length === 3 && queue.snapshot.state === "idle" && !queue.snapshot.activeJob);

  // Root Cause. was retried without the fixed seed; Fix. merged into the next chunk with leading silence.
  assert.ok(synthesized.some((call) => call.text === "Root Cause." && call.seed === null));
  assert.ok(synthesized.some((call) => call.text === "Fix. Clear the cache."));
  assert.ok(played[0].readUInt32LE(40) > tiny.readUInt32LE(40) + 350 * 88);
  assert.equal(playedText(played[1]), "The cache is stale.");
  assert.equal(playedText(played[2]), "Fix. Clear the cache.");
  queue.dispose();
});

test("prependSilence keeps the WAV header consistent", () => {
  const wav = Buffer.alloc(44 + 8820);
  wav.write("RIFF", 0);
  wav.write("WAVE", 8);
  wav.write("data", 36);
  wav.writeUInt32LE(8820, 40);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("payload", 44);
  const padded = prependSilence(wav, 100);
  assert.equal(padded.length, wav.length + 8820);
  assert.equal(padded.readUInt32LE(40), 17640);
  assert.equal(padded.readUInt32LE(4), padded.length - 8);
  assert.equal(padded.subarray(44, 44 + 8820).every((byte) => byte === 0), true);
  assert.equal(padded.subarray(44 + 8820, 44 + 8820 + 7).toString(), "payload");
});

test("immediate cancellation aborts active work", async () => {
  const { config, client, queue } = harness(freshDefaultConfig());
  config.enabled = true;
  let aborted = false;
  client.synthesize = (_text, _config, signal) => new Promise<SynthesisResult>((_resolve, reject) => {
    signal.addEventListener("abort", () => {
      aborted = true;
      reject(new Error("aborted"));
    }, { once: true });
  });
  queue.speak("active");
  await waitFor(() => queue.snapshot.activeJob !== null);
  queue.cancelAll();
  await waitFor(() => aborted && !queue.snapshot.activeJob);
  assert.equal(aborted, true);
  queue.dispose();
});
