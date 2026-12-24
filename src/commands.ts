import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ResponseMode, TransportPreference } from "./config.ts";
import { STATIC_PATHS } from "./config-edit.ts";
import type { ExtensionController } from "./controller.ts";

interface Choice {
  value: string;
  description: string;
}

interface CompletionItem extends Choice {
  label: string;
}

const SUBCOMMANDS: readonly Choice[] = [
  { value: "status", description: "Show enabled state, mode, server health, voice, playback, and last error" },
  { value: "on", description: "Enable speech for upcoming responses" },
  { value: "off", description: "Disable speech and apply playback.onDisable" },
  { value: "toggle", description: "Flip enabled state and persist it" },
  { value: "stop", description: "Cancel synthesis, pending jobs, and playback now" },
  { value: "test", description: "Speak a test line even while disabled: /tts test [text]" },
  { value: "mode", description: "Choose which response text is spoken" },
  { value: "transport", description: "Choose how synthesis is requested" },
  { value: "voice", description: "Select a ZONOS3 server speaker by name or id" },
  { value: "hotkey", description: "Rebind the toggle shortcut: /tts hotkey ctrl+shift+y (run /reload after)" },
  { value: "set", description: "Change an allowlisted setting: /tts set <key> <value>" },
  { value: "unset", description: "Restore a setting default or drop a dynamic control: /tts unset <key>" },
  { value: "player", description: "Change the WAV player: /tts player <command> [args...]" },
];

const MODES: readonly Choice[] = [
  { value: "final-block", description: "Last text block of the final assistant message (default)" },
  { value: "final-message", description: "Every text block of the final assistant message" },
  { value: "since-last-tool", description: "Assistant text after the last tool result" },
  { value: "all-text", description: "Every assistant text block as it finishes streaming, including tool preambles" },
];

const TRANSPORTS: readonly Choice[] = [
  { value: "auto", description: "Use the HTTP server, fall back to the CLI on transport failures" },
  { value: "http", description: "HTTP server only; never fall back" },
  { value: "cli", description: "CLI launcher only" },
];

const MODE_NAMES = MODES.map((mode) => mode.value) as ResponseMode[];
const TRANSPORT_NAMES = TRANSPORTS.map((transport) => transport.value) as TransportPreference[];

const BOOLEANS: readonly Choice[] = [
  { value: "true", description: "On" },
  { value: "false", description: "Off" },
];

// Every STATIC_PATHS entry must be described here; the unit test enforces it.
const SETTING_DESCRIPTIONS: Record<string, string> = {
  "enabled": "Speak responses after each agent run (true/false)",
  "shortcut": "Pi shortcut that toggles speech, e.g. ctrl+shift+y (run /reload after)",
  "transport": "auto | http | cli",
  "response.mode": "final-block | final-message | since-last-tool | all-text",
  "response.includeTruncated": "Also speak responses cut off by the token limit (true/false)",
  "response.maxCharacters": "Cleaned text longer than this is rejected or truncated (100-1000000)",
  "response.chunkCharacters": "Characters per synthesis chunk (1-maxCharacters)",
  "response.overflow": "reject | truncate",
  "response.closeSentences": "Add terminal punctuation to chunk tails so speech finishes cleanly (true/false)",
  "response.leadSilenceMs": "Leading WAV silence in milliseconds so short clips start cleanly (0-1000)",
  "response.tailSilenceMs": "Trailing WAV silence in milliseconds to avoid clipped playback (0-1000)",
  "response.sectionPauseMs": "Pause in milliseconds between headings, sections, and paragraphs (0-2000)",
  "response.speakQuestions": "Speak ask_question prompts aloud (true/false)",
  "response.markdown.fencedCode": "skip | speak fenced code blocks",
  "response.markdown.inlineCode": "skip | speak inline code",
  "response.markdown.links": "label | label-and-url | skip",
  "response.markdown.images": "skip | alt",
  "voice.speakerId": "ZONOS3 server speaker or embedding id; empty uses the server default",
  "voice.speakerMode": "embedding | reference (reference is HTTP-only)",
  "voice.cliLanguage": "Voice directory under gguf/voices for the CLI fallback",
  "voice.cliName": "CLI fallback voice, e.g. Sakura_en-anime_F_1",
  "zonos.language": "Model language code, e.g. en_us",
  "zonos.textNormalization": "Normalize numbers and punctuation before synthesis (true/false)",
  "zonos.maxFrames": "Audio frame budget per chunk at 15 Hz (1-9000)",
  "zonos.speakingRate": "Speaking rate in bytes/second, or null for the model default (0.1-100)",
  "zonos.maxSpeakingRate": "Upper speaking-rate cap that avoids clipped endings (0.1-100, default 16)",
  "zonos.loudness": "Target loudness in LUFS, e.g. -20, or null (-60-0)",
  "zonos.fmax": "Bandwidth limit in Hz, e.g. 16000, or null (1000-48000)",
  "zonos.headroomDb": "Output attenuation in dB (0-24)",
  "zonos.silencePrefillFrames": "Leading codec-silence frames (0-30)",
  "zonos.seed": "Fixed sampling seed, or null for random",
  "http.baseUrl": "ZONOS3 HTTP server base URL",
  "http.tokenEnv": "Environment variable holding the bearer token",
  "http.healthTimeoutMs": "Health probe timeout in milliseconds",
  "http.requestTimeoutMs": "Synthesis request timeout in milliseconds",
  "cli.path": "ZONOS3 CLI launcher path; empty disables the CLI fallback",
  "cli.timeoutMs": "CLI synthesis timeout in milliseconds",
  "cli.args": "Extra launcher arguments as a JSON array, e.g. [\"--backend\",\"gpu\"]",
  "playback.command": "Audio player executable; the WAV arrives on stdin",
  "playback.args": "Player arguments as a JSON array",
  "playback.onNewResponse": "interrupt | enqueue a newer response",
  "playback.onNewRun": "interrupt | continue speech when a new agent run starts",
  "playback.onDisable": "immediate | finish-response",
  "playback.onAbort": "interrupt | continue speech when Pi aborts a run",
};

const DYNAMIC_SETTINGS: readonly Choice[] = [
  { value: "zonos.controls.", description: "Steering dose -100..100, e.g. zonos.controls.mood.arousal 1" },
  { value: "http.request.", description: "Extra GenerateRequest field, e.g. http.request.temperature 0.8" },
];

const SETTING_VALUES: Record<string, readonly Choice[]> = {
  "enabled": BOOLEANS,
  "transport": TRANSPORTS,
  "response.mode": MODES,
  "response.includeTruncated": BOOLEANS,
  "response.overflow": [
    { value: "reject", description: "Refuse to speak over-long text" },
    { value: "truncate", description: "Speak the leading portion only" },
  ],
  "response.closeSentences": BOOLEANS,
  "response.speakQuestions": BOOLEANS,
  "response.markdown.fencedCode": [
    { value: "skip", description: "Drop fenced code blocks" },
    { value: "speak", description: "Read fenced code blocks aloud" },
  ],
  "response.markdown.inlineCode": [
    { value: "skip", description: "Drop inline code" },
    { value: "speak", description: "Read inline code aloud" },
  ],
  "response.markdown.links": [
    { value: "label", description: "Speak the link label only" },
    { value: "label-and-url", description: "Speak the label and keep the URL" },
    { value: "skip", description: "Drop links entirely" },
  ],
  "response.markdown.images": [
    { value: "skip", description: "Drop images" },
    { value: "alt", description: "Speak the alt text" },
  ],
  "voice.speakerMode": [
    { value: "embedding", description: "Use the speaker embedding id" },
    { value: "reference", description: "Use reference audio (HTTP only)" },
  ],
  "zonos.textNormalization": BOOLEANS,
  "playback.onNewResponse": [
    { value: "interrupt", description: "Cancel older speech and speak the newest response" },
    { value: "enqueue", description: "Queue the newest response after the current one" },
  ],
  "playback.onNewRun": [
    { value: "interrupt", description: "Stop stale speech when another run starts" },
    { value: "continue", description: "Let stale speech finish" },
  ],
  "playback.onDisable": [
    { value: "immediate", description: "Abort everything on disable" },
    { value: "finish-response", description: "Finish the active response, drop pending jobs" },
  ],
  "playback.onAbort": [
    { value: "interrupt", description: "Cancel speech when the run is aborted" },
    { value: "continue", description: "Let speech finish after an abort" },
  ],
};

function completionItems(items: readonly Choice[], partial: string, valuePrefix = ""): CompletionItem[] {
  const matches = items.filter((item) => item.value.startsWith(partial)).map((item) => ({
    value: valuePrefix ? `${valuePrefix} ${item.value}` : item.value,
    description: item.description,
  }));
  const labelWidth = Math.max(0, ...matches.map((item) => item.value.length));
  // Pi hardcodes a 32-column gap when argument completions carry `description`.
  // Packing it into `label` keeps descriptions adjacent while `value` is what gets inserted.
  return matches.map((item) => ({
    value: item.value,
    label: item.description ? `${item.value.padEnd(labelWidth)}  ${item.description}` : item.value,
    description: "",
  }));
}

function settingCompletions(partial: string, valuePrefix: string): CompletionItem[] {
  const staticSettings = [...STATIC_PATHS].map((path) => ({ value: path, description: SETTING_DESCRIPTIONS[path] ?? "" }));
  return completionItems([...staticSettings, ...DYNAMIC_SETTINGS], partial, valuePrefix);
}

function valueCompletions(path: string, partial: string, valuePrefix: string): CompletionItem[] {
  return completionItems(SETTING_VALUES[path] ?? [], partial, valuePrefix);
}

export function parseCommandLine(input: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote = "";
  let escaped = false;
  let started = false;
  for (const character of input.trim()) {
    if (escaped) {
      current += character;
      escaped = false;
      started = true;
      continue;
    }
    if (character === "\\") {
      escaped = true;
      started = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = "";
      else current += character;
      started = true;
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      started = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (started) args.push(current);
      current = "";
      started = false;
      continue;
    }
    current += character;
    started = true;
  }
  if (escaped) current += "\\";
  if (quote) throw new Error("Unclosed quote in command arguments");
  if (started) args.push(current);
  return args;
}

function parseValue(input: string): unknown {
  try {
    return JSON.parse(input) as unknown;
  } catch {
    return input;
  }
}

function notify(ctx: ExtensionContext, message: string, kind: "info" | "warning" | "error" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(message, kind);
}

export function registerTtsCommand(pi: ExtensionAPI, controller: ExtensionController): void {
  pi.registerCommand("tts", {
    description: "Configure and test local ZONOS3 speech",
    getArgumentCompletions: (prefix) => {
      const parts = prefix.trimStart().split(/\s+/);
      const command = parts[0] ?? "";
      if (parts.length === 1) return completionItems(SUBCOMMANDS, command);
      const partial = parts[1] ?? "";
      if (command === "mode") return completionItems(MODES, partial, command);
      if (command === "transport") return completionItems(TRANSPORTS, partial, command);
      if (command === "set" || command === "unset") {
        if (parts.length === 2) return settingCompletions(partial, command);
        if (command === "unset") return [];
        return valueCompletions(partial, parts[2] ?? "", `set ${partial}`);
      }
      return [];
    },
    handler: async (args, ctx) => {
      controller.setContext(ctx);
      const match = args.trim().match(/^(\S+)(?:\s+([\s\S]*))?$/);
      const subcommand = match?.[1] ?? "status";
      const rest = match?.[2] ?? "";
      try {
        switch (subcommand) {
          case "status":
            await controller.showStatus(ctx);
            return;
          case "on":
            controller.setEnabled(true);
            notify(ctx, "Zonos TTS enabled.");
            return;
          case "off":
            controller.setEnabled(false);
            notify(ctx, "Zonos TTS disabled.");
            return;
          case "toggle": {
            const enabled = controller.toggle();
            notify(ctx, `Zonos TTS ${enabled ? "enabled" : "disabled"}.`);
            return;
          }
          case "stop":
            controller.stop();
            notify(ctx, "Speech stopped.");
            return;
          case "test": {
            const text = rest.trim() || "Pi Zonos three text to speech is ready.";
            if (!controller.test(text)) throw new Error("Test speech could not be queued");
            notify(ctx, "Zonos speech test queued.");
            return;
          }
          case "mode": {
            const mode = rest.trim() as ResponseMode;
            if (!MODE_NAMES.includes(mode)) throw new Error(`Mode must be one of: ${MODE_NAMES.join(", ")}`);
            controller.setMode(mode);
            notify(ctx, `Speech mode set to ${mode}. It applies to the next agent run.`);
            return;
          }
          case "transport": {
            const transport = rest.trim() as TransportPreference;
            if (!TRANSPORT_NAMES.includes(transport)) throw new Error(`Transport must be one of: ${TRANSPORT_NAMES.join(", ")}`);
            controller.setTransport(transport);
            notify(ctx, `Transport set to ${transport}.`);
            return;
          }
          case "voice":
            await controller.selectVoice(rest, ctx);
            return;
          case "hotkey": {
            const shortcut = rest.trim();
            if (!shortcut) throw new Error("Usage: /tts hotkey ctrl+shift+y");
            controller.setShortcut(shortcut);
            notify(ctx, `Shortcut saved as ${shortcut}. Run /reload to apply it.`, "warning");
            return;
          }
          case "set": {
            const tokens = parseCommandLine(rest);
            if (tokens.length < 2) throw new Error("Usage: /tts set <allowlisted-key> <JSON-value>");
            const [path, ...value] = tokens;
            controller.setValue(path, parseValue(value.join(" ")));
            notify(ctx, `Saved ${path}.`);
            return;
          }
          case "unset": {
            const path = rest.trim();
            if (!path) throw new Error("Usage: /tts unset <allowlisted-key>");
            controller.unsetValue(path);
            notify(ctx, `Restored ${path}.`);
            return;
          }
          case "player": {
            const tokens = parseCommandLine(rest);
            if (!tokens.length) throw new Error("Usage: /tts player <command> [args...]");
            controller.setPlayer(tokens[0], tokens.slice(1));
            notify(ctx, `Audio player set to ${tokens[0]}.`);
            return;
          }
          default:
            throw new Error(`Unknown /tts subcommand: ${subcommand}. Run /tts status.`);
        }
      } catch (error) {
        notify(ctx, error instanceof Error ? error.message : String(error), "error");
      }
    },
  });
}
