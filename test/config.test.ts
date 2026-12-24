import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { freshDefaultConfig, loadConfig, normalizeConfig, saveConfig } from "../src/config.ts";
import { setConfigValue, unsetConfigValue } from "../src/config-edit.ts";
import { buildCliArgs, buildHttpRequest } from "../src/zonos/options.ts";

test("partial configuration retains defaults and rejects controlled options", () => {
  const config = normalizeConfig({ response: { mode: "final-message" }, zonos: { speakingRate: 18 } });
  assert.equal(config.response.mode, "final-message");
  assert.equal(config.response.chunkCharacters, 600);
  assert.equal(config.zonos.speakingRate, 18);
  assert.throws(() => normalizeConfig({ http: { request: { stream: true } } }), /extension-controlled/);
  assert.throws(() => normalizeConfig({ cli: { args: ["--output", "/tmp/x.wav"] } }), /extension-controlled/);
  assert.throws(() => normalizeConfig({ cli: { args: ["literal input"] } }), /positional input/);
  assert.throws(() => normalizeConfig({ unknown: true }), /Unknown configuration key/);
  assert.throws(() => normalizeConfig({ shortcut: "ctrl+ctrl+y" }), /duplicate modifier/);
  assert.throws(() => normalizeConfig({ shortcut: "ctrl+notAKey" }), /Invalid shortcut/);
  assert.equal(normalizeConfig({ shortcut: "ctrl++" }).shortcut, "ctrl++");
});

test("empty speaker id and CLI path are accepted and disable their features", () => {
  const config = normalizeConfig({});
  assert.equal(config.voice.speakerId, "");
  assert.equal(config.cli.path, "");
  const request = buildHttpRequest("hello", config);
  assert.ok(!("speaker_embedding_id" in request));
  assert.ok(!("speaker_mode" in request));
  const withSpeaker = freshDefaultConfig();
  withSpeaker.voice.speakerId = "speaker_1";
  assert.equal(buildHttpRequest("hello", withSpeaker).speaker_embedding_id, "speaker_1");
});

test("dynamic settings are validated and can be unset", () => {
  let config = freshDefaultConfig();
  config = setConfigValue(config, "zonos.controls.emotions.happy", 1.5);
  config = setConfigValue(config, "http.request.temperature", 0.8);
  assert.equal(config.zonos.controls["emotions.happy"], 1.5);
  assert.equal(config.http.request.temperature, 0.8);
  config = unsetConfigValue(config, "zonos.controls.emotions.happy");
  config = unsetConfigValue(config, "http.request.temperature");
  assert.deepEqual(config.zonos.controls, {});
  assert.deepEqual(config.http.request, {});
  assert.throws(() => setConfigValue(config, "__proto__.polluted", true), /Unsafe|not allowlisted/);
});

test("HTTP and CLI mapping preserves shared options and extension-owned fields", () => {
  const config = freshDefaultConfig();
  config.zonos.speakingRate = 18;
  config.zonos.controls["emotions.happy"] = 1;
  config.http.request.temperature = 0.8;
  const http = buildHttpRequest("hello", config);
  assert.equal(http.text, "hello");
  assert.equal(http.stream, false);
  assert.equal(http.format, "wav");
  assert.equal(http.temperature, 0.8);
  assert.deepEqual(http.condition_values, { speaking_rate: 18, fmax: 16000 });
  assert.deepEqual(http.controls, { "emotions.happy": 1 });
  const cli = buildCliArgs(config, "/tmp/input file.txt", "/tmp/output file.wav");
  assert.deepEqual(cli.slice(-4), ["--output", "/tmp/output file.wav", "--", "/tmp/input file.txt"]);
  assert.ok(cli.includes("--speaking-rate"));
  assert.ok(cli.includes("emotions.happy=1"));
});

test("configuration persistence round-trips through an isolated file", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".test-tmp-"));
  try {
    const path = join(directory, "settings.json");
    const config = freshDefaultConfig();
    config.enabled = true;
    saveConfig(config, path);
    assert.equal(loadConfig(path, {}).enabled, true);
    assert.match(await readFile(path, "utf8"), /"enabled": true/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
