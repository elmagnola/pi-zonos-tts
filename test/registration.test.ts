import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import registerExtension from "../index.ts";
import { loadConfig } from "../src/config.ts";

test("extension registers lifecycle hooks, command, capability, and working toggle", async () => {
  const directory = await mkdtemp(join(process.cwd(), ".test-tmp-"));
  const previousPath = process.env.PI_ZONOS3_TTS_CONFIG;
  const configPath = join(directory, "settings.json");
  process.env.PI_ZONOS3_TTS_CONFIG = configPath;
  const events = new Map<string, Function>();
  const commands = new Map<string, unknown>();
  const shortcuts = new Map<string, { handler: (ctx: ExtensionContext) => void }>();
  let readOnly = false;
  const pi = {
    registerCapabilities: (capabilities: { messagesReadOnly: boolean }) => { readOnly = capabilities.messagesReadOnly; },
    registerShortcut: (key: string, options: { handler: (ctx: ExtensionContext) => void }) => shortcuts.set(key, options),
    registerCommand: (name: string, options: unknown) => commands.set(name, options),
    on: (name: string, handler: Function) => { events.set(name, handler); return () => {}; },
  } as unknown as ExtensionAPI;
  const ctx = {
    hasUI: false,
    ui: { setStatus: () => {}, notify: () => {} },
  } as unknown as ExtensionContext;

  try {
    registerExtension(pi);
    assert.equal(readOnly, true);
    assert.ok(shortcuts.has("ctrl+shift+y"));
    assert.ok(commands.has("tts"));
    for (const name of ["session_start", "agent_start", "message_start", "message_update", "message_end", "agent_end", "agent_settled", "session_shutdown"]) {
      assert.ok(events.has(name), `missing ${name}`);
    }
    const command = commands.get("tts") as { handler: (args: string, ctx: ExtensionContext) => Promise<void> };
    await command.handler("mode final-message", ctx);
    await command.handler("set zonos.speakingRate 18", ctx);
    await command.handler("transport cli", ctx);
    assert.equal(loadConfig(configPath, {}).response.mode, "final-message");
    assert.equal(loadConfig(configPath, {}).zonos.speakingRate, 18);
    assert.equal(loadConfig(configPath, {}).transport, "cli");
    shortcuts.get("ctrl+shift+y")!.handler(ctx);
    assert.equal(loadConfig(configPath, {}).enabled, true);
    events.get("session_shutdown")!({}, ctx);
  } finally {
    if (previousPath === undefined) delete process.env.PI_ZONOS3_TTS_CONFIG;
    else process.env.PI_ZONOS3_TTS_CONFIG = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});
