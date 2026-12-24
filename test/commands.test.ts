import test from "node:test";
import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerTtsCommand } from "../src/commands.ts";
import { STATIC_PATHS } from "../src/config-edit.ts";

interface Item {
  value: string;
  label: string;
  description?: string;
}

function completions(prefix: string): Item[] {
  let provider: ((prefix: string) => Item[] | null) | undefined;
  const pi = {
    registerCommand: (_name: string, options: { getArgumentCompletions?: typeof provider }) => {
      provider = options.getArgumentCompletions;
    },
  } as unknown as ExtensionAPI;
  registerTtsCommand(pi, {} as never);
  return provider?.(prefix) ?? [];
}

test("every /tts completion item explains itself with tight spacing", () => {
  for (const prefix of ["", "set ", "unset ", "mode ", "transport ", "set response.markdown.links ", "set enabled "]) {
    const items = completions(prefix);
    assert.ok(items.length > 0, `no completions for ${JSON.stringify(prefix)}`);
    for (const item of items) {
      assert.equal(item.description, "");
      assert.ok(item.label.startsWith(item.value), `${prefix}${item.value} label does not start with value`);
      assert.ok(item.label.slice(item.value.length).trim().length > 0, `${prefix}${item.value} has no description`);
      assert.ok(item.label.slice(item.value.length).startsWith("  "), `${prefix}${item.value} lacks a small gap`);
    }
  }
  const subcommands = completions("");
  const labelWidth = Math.max(...subcommands.map((item) => item.value.length));
  for (const item of subcommands) {
    assert.equal(item.label.slice(labelWidth, labelWidth + 2), "  ", `${item.value} description is not aligned`);
    assert.notEqual(item.label[labelWidth + 2], " ", `${item.value} has extra padding`);
  }
});

test("settings completions cover the allowlist and offer enum values", () => {
  const settings = completions("set ").map((item) => item.value);
  for (const path of STATIC_PATHS) assert.ok(settings.includes(`set ${path}`), `missing completion for ${path}`);
  assert.ok(settings.includes("set zonos.controls."));
  assert.equal(completions("set response.mode ").length, 4);
  assert.deepEqual(completions("set enabled ").map((item) => item.value), ["set enabled true", "set enabled false"]);
  assert.deepEqual(completions("unset zonos.speaking").map((item) => item.value), ["unset zonos.speakingRate"]);
});
