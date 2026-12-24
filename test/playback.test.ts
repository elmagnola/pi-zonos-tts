import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { freshDefaultConfig } from "../src/config.ts";
import { WavPlayback } from "../src/playback.ts";

function wav(): Buffer {
  const buffer = Buffer.alloc(46);
  buffer.write("RIFF", 0);
  buffer.write("WAVE", 8);
  return buffer;
}

test("WAV playback streams stdin to the configured player", async () => {
  const config = freshDefaultConfig().playback;
  config.command = "/bin/cat";
  config.args = ["/dev/null"];
  await new WavPlayback().play(wav(), config, new AbortController().signal);
});

test("aborting playback terminates the player and rejects with AbortError", async () => {
  const config = freshDefaultConfig().playback;
  config.command = process.execPath;
  config.args = [fileURLToPath(new URL("./fixtures/slow-player.mjs", import.meta.url))];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30);
  await assert.rejects(
    new WavPlayback().play(wav(), config, controller.signal),
    (error: unknown) => error instanceof Error && error.name === "AbortError",
  );
  clearTimeout(timer);
});
