import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type ResponseMode = "final-block" | "final-message" | "since-last-tool" | "all-text";
export type TransportPreference = "auto" | "http" | "cli";
export type InterruptPolicy = "interrupt" | "enqueue";
export type NewRunPolicy = "interrupt" | "continue";
export type DisablePolicy = "immediate" | "finish-response";
export type AbortPolicy = "interrupt" | "continue";

export interface MarkdownSpeechPolicy {
  fencedCode: "skip" | "speak";
  inlineCode: "skip" | "speak";
  links: "label" | "label-and-url" | "skip";
  images: "skip" | "alt";
}

export interface ResponseConfig {
  mode: ResponseMode;
  includeTruncated: boolean;
  maxCharacters: number;
  chunkCharacters: number;
  overflow: "reject" | "truncate";
  closeSentences: boolean;
  leadSilenceMs: number;
  tailSilenceMs: number;
  sectionPauseMs: number;
  speakQuestions: boolean;
  markdown: MarkdownSpeechPolicy;
}

export interface VoiceConfig {
  speakerId: string;
  speakerMode: "embedding" | "reference";
  cliLanguage: string;
  cliName: string;
}

export interface ZonosConfig {
  language: string;
  textNormalization: boolean;
  maxFrames: number;
  speakingRate: number | null;
  maxSpeakingRate: number;
  loudness: number | null;
  fmax: number | null;
  headroomDb: number;
  silencePrefillFrames: number;
  seed: number | null;
  controls: Record<string, number>;
}

export interface HttpConfig {
  baseUrl: string;
  tokenEnv: string;
  healthTimeoutMs: number;
  requestTimeoutMs: number;
  request: Record<string, unknown>;
}

export interface CliConfig {
  path: string;
  timeoutMs: number;
  args: string[];
}

export interface PlaybackConfig {
  command: string;
  args: string[];
  onNewResponse: InterruptPolicy;
  onNewRun: NewRunPolicy;
  onDisable: DisablePolicy;
  onAbort: AbortPolicy;
}

export interface PiZonosConfig {
  enabled: boolean;
  shortcut: string;
  response: ResponseConfig;
  transport: TransportPreference;
  voice: VoiceConfig;
  zonos: ZonosConfig;
  http: HttpConfig;
  cli: CliConfig;
  playback: PlaybackConfig;
}

export const DEFAULT_CONFIG: PiZonosConfig = {
  enabled: false,
  shortcut: "ctrl+shift+y",
  response: {
    mode: "final-block",
    includeTruncated: false,
    maxCharacters: 12000,
    chunkCharacters: 600,
    overflow: "reject",
    closeSentences: true,
    leadSilenceMs: 200,
    tailSilenceMs: 250,
    sectionPauseMs: 400,
    speakQuestions: true,
    markdown: { fencedCode: "skip", inlineCode: "speak", links: "label", images: "skip" },
  },
  transport: "auto",
  // An empty speakerId leaves speaker choice to the Zonos server default.
  voice: {
    speakerId: "",
    speakerMode: "embedding",
    cliLanguage: "English",
    cliName: "Sakura_en-anime_F_1",
  },
  zonos: {
    language: "en_us",
    textNormalization: true,
    maxFrames: 1000,
    speakingRate: null,
    maxSpeakingRate: 16,
    loudness: null,
    fmax: 16000,
    headroomDb: 3,
    silencePrefillFrames: 3,
    seed: null,
    controls: {},
  },
  http: {
    baseUrl: "http://127.0.0.1:1919",
    tokenEnv: "ZONOS3_ACCESS_TOKEN",
    healthTimeoutMs: 750,
    requestTimeoutMs: 120000,
    request: {},
  },
  // An empty path disables the CLI fallback; HTTP-only until the user configures a launcher.
  cli: { path: "", timeoutMs: 120000, args: [] },
  playback: {
    command: "pw-play",
    args: [],
    onNewResponse: "interrupt",
    onNewRun: "interrupt",
    onDisable: "immediate",
    onAbort: "interrupt",
  },
};

type UnknownRecord = Record<string, unknown>;

const RESPONSE_MODES = new Set(["final-block", "final-message", "since-last-tool", "all-text"]);
const CONTROLLED_HTTP_FIELDS = new Set([
  "text", "stream", "format", "language", "text_normalization", "max_tokens",
  "condition_values", "condition_buckets", "headroom_db", "silence_prefill_frames",
  "seed", "controls", "control_spans", "speaker_embedding_id", "speaker_mode",
  "speaker_audio_base64", "speaker_embedding_base64", "speaker_reference_codes",
]);
const CONTROLLED_CLI_ARGS = new Set([
  "-o", "--output", "--output-file", "--prompt", "--play", "--no-play", "--audio-player", "--",
]);
const CLI_VALUE_ARGS = new Set([
  "-p", "--profile", "--take", "--seed", "-o", "--output", "--cli", "--model", "--decoder",
  "--steer", "--voice-language", "--voice-name", "--voice-embedding", "--prompt", "--output-file",
  "--audio-player", "--backend", "--max-frames", "--cfg-scale", "--silence-prefill", "--headroom-db",
  "--speaking-rate", "--loudness", "--fmax", "--control", "--control-span", "--control-span-rate",
  "--steer-hold", "--steer-onset", "--steer-ramp", "--extra-arg",
]);
const SHORTCUT_KEYS = new Set([
  ..."abcdefghijklmnopqrstuvwxyz0123456789",
  ...["`", "-", "=", "[", "]", "\\", ";", "'", ",", ".", "/", "!", "@", "#", "$", "%", "^", "&", "*", "(", ")", "_", "+", "|", "~", "{", "}", ":", "<", ">", "?"],
  "escape", "esc", "enter", "return", "tab", "space", "backspace", "delete", "insert", "clear",
  "home", "end", "pageup", "pagedown", "up", "down", "left", "right",
  ...Array.from({ length: 12 }, (_, index) => `f${index + 1}`),
]);
const SHORTCUT_MODIFIERS = ["ctrl", "shift", "alt", "super"];

export function freshDefaultConfig(): PiZonosConfig {
  return structuredClone(DEFAULT_CONFIG);
}

export function resolveConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.PI_ZONOS3_TTS_CONFIG) return env.PI_ZONOS3_TTS_CONFIG;
  return join(env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "pi-zonos3-tts.json");
}

function object(value: unknown, path: string): UnknownRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as UnknownRecord;
}

function knownKeys(value: UnknownRecord, allowed: readonly string[], path: string): void {
  const allowedSet = new Set(allowed);
  for (const key of Object.keys(value)) {
    if (!allowedSet.has(key)) throw new Error(`Unknown configuration key: ${path}.${key}`);
  }
}

function string(value: unknown, path: string, allowEmpty = false): string {
  if (typeof value !== "string" || (!allowEmpty && !value.trim())) {
    throw new Error(`${path} must be ${allowEmpty ? "a string" : "a non-empty string"}`);
  }
  return value.trim();
}

function boolean(value: unknown, path: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${path} must be a boolean`);
  return value;
}

function number(value: unknown, path: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${path} must be a number from ${min} to ${max}`);
  }
  return value;
}

function integer(value: unknown, path: string, min: number, max: number): number {
  const parsed = number(value, path, min, max);
  if (!Number.isInteger(parsed)) throw new Error(`${path} must be an integer`);
  return parsed;
}

function nullableNumber(value: unknown, path: string, min: number, max: number): number | null {
  return value === null ? null : number(value, path, min, max);
}

function enumValue<T extends string>(value: unknown, path: string, values: readonly T[]): T {
  if (typeof value !== "string" || !values.includes(value as T)) {
    throw new Error(`${path} must be one of: ${values.join(", ")}`);
  }
  return value as T;
}

function stringArray(value: unknown, path: string): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new Error(`${path} must be an array of strings`);
  }
  return [...value] as string[];
}

function controls(value: unknown): Record<string, number> {
  const result = object(value, "zonos.controls");
  return Object.fromEntries(Object.entries(result).map(([key, dose]) => [
    string(key, "zonos.controls key"),
    number(dose, `zonos.controls.${key}`, -100, 100),
  ]));
}

function httpRequest(value: unknown): Record<string, unknown> {
  const request = object(value, "http.request");
  for (const key of Object.keys(request)) {
    if (CONTROLLED_HTTP_FIELDS.has(key)) {
      throw new Error(`http.request.${key} is extension-controlled; use the shared Zonos settings`);
    }
    if (["__proto__", "constructor", "prototype"].includes(key)) {
      throw new Error(`Unsafe http.request key: ${key}`);
    }
  }
  return structuredClone(request);
}

function validateCliArgs(value: unknown): string[] {
  const args = stringArray(value, "cli.args");
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    const option = argument.startsWith("--") && argument.includes("=")
      ? argument.slice(0, argument.indexOf("="))
      : argument;
    if (CONTROLLED_CLI_ARGS.has(option)) {
      throw new Error(`cli.args contains extension-controlled argument: ${option}`);
    }
    if (CLI_VALUE_ARGS.has(option)) {
      if (argument.includes("=")) continue;
      index += 1;
      if (index >= args.length) throw new Error(`cli.args option needs a value: ${option}`);
      continue;
    }
    if (!argument.startsWith("-")) {
      throw new Error(`cli.args cannot contain positional input: ${argument}`);
    }
  }
  return args;
}

function shortcut(value: unknown): string {
  const binding = string(value, "shortcut").toLowerCase();
  let key = binding;
  const modifiers = new Set<string>();
  while (true) {
    const modifier = SHORTCUT_MODIFIERS.find((name) => key.startsWith(`${name}+`));
    if (!modifier) break;
    if (modifiers.has(modifier)) throw new Error("shortcut contains a duplicate modifier");
    modifiers.add(modifier);
    key = key.slice(modifier.length + 1);
  }
  if (!SHORTCUT_KEYS.has(key) || (key.includes("+") && key !== "+")) {
    throw new Error(`Invalid shortcut: ${String(value)}`);
  }
  return String(value).trim();
}

export function normalizeConfig(input: unknown): PiZonosConfig {
  const raw = object(input, "config");
  knownKeys(raw, ["enabled", "shortcut", "response", "transport", "voice", "zonos", "http", "cli", "playback"], "config");
  const defaults = freshDefaultConfig();
  const response = object(raw.response ?? defaults.response, "response");
  const markdown = object(response.markdown ?? defaults.response.markdown, "response.markdown");
  const voice = object(raw.voice ?? defaults.voice, "voice");
  const zonos = object(raw.zonos ?? defaults.zonos, "zonos");
  const http = object(raw.http ?? defaults.http, "http");
  const cli = object(raw.cli ?? defaults.cli, "cli");
  const playback = object(raw.playback ?? defaults.playback, "playback");

  knownKeys(response, ["mode", "includeTruncated", "maxCharacters", "chunkCharacters", "overflow", "closeSentences", "leadSilenceMs", "tailSilenceMs", "sectionPauseMs", "speakQuestions", "markdown"], "response");
  knownKeys(markdown, ["fencedCode", "inlineCode", "links", "images"], "response.markdown");
  knownKeys(voice, ["speakerId", "speakerMode", "cliLanguage", "cliName"], "voice");
  knownKeys(zonos, ["language", "textNormalization", "maxFrames", "speakingRate", "maxSpeakingRate", "loudness", "fmax", "headroomDb", "silencePrefillFrames", "seed", "controls"], "zonos");
  knownKeys(http, ["baseUrl", "tokenEnv", "healthTimeoutMs", "requestTimeoutMs", "request"], "http");
  knownKeys(cli, ["path", "timeoutMs", "args"], "cli");
  knownKeys(playback, ["command", "args", "onNewResponse", "onNewRun", "onDisable", "onAbort"], "playback");

  const maxCharacters = integer(response.maxCharacters ?? defaults.response.maxCharacters, "response.maxCharacters", 100, 1000000);
  const chunkCharacters = integer(response.chunkCharacters ?? defaults.response.chunkCharacters, "response.chunkCharacters", 1, maxCharacters);
  const baseUrl = string(http.baseUrl ?? defaults.http.baseUrl, "http.baseUrl");
  const parsedUrl = new URL(baseUrl);
  if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error("http.baseUrl must use HTTP or HTTPS");

  const seedValue = zonos.seed ?? defaults.zonos.seed;
  const config: PiZonosConfig = {
    enabled: boolean(raw.enabled ?? defaults.enabled, "enabled"),
    shortcut: shortcut(raw.shortcut ?? defaults.shortcut),
    response: {
      mode: enumValue(response.mode ?? defaults.response.mode, "response.mode", [...RESPONSE_MODES] as ResponseMode[]),
      includeTruncated: boolean(response.includeTruncated ?? defaults.response.includeTruncated, "response.includeTruncated"),
      maxCharacters,
      chunkCharacters,
      overflow: enumValue(response.overflow ?? defaults.response.overflow, "response.overflow", ["reject", "truncate"] as const),
      closeSentences: boolean(response.closeSentences ?? defaults.response.closeSentences, "response.closeSentences"),
      leadSilenceMs: integer(response.leadSilenceMs ?? defaults.response.leadSilenceMs, "response.leadSilenceMs", 0, 1000),
      tailSilenceMs: integer(response.tailSilenceMs ?? defaults.response.tailSilenceMs, "response.tailSilenceMs", 0, 1000),
      sectionPauseMs: integer(response.sectionPauseMs ?? defaults.response.sectionPauseMs, "response.sectionPauseMs", 0, 2000),
      speakQuestions: boolean(response.speakQuestions ?? defaults.response.speakQuestions, "response.speakQuestions"),
      markdown: {
        fencedCode: enumValue(markdown.fencedCode ?? defaults.response.markdown.fencedCode, "response.markdown.fencedCode", ["skip", "speak"] as const),
        inlineCode: enumValue(markdown.inlineCode ?? defaults.response.markdown.inlineCode, "response.markdown.inlineCode", ["skip", "speak"] as const),
        links: enumValue(markdown.links ?? defaults.response.markdown.links, "response.markdown.links", ["label", "label-and-url", "skip"] as const),
        images: enumValue(markdown.images ?? defaults.response.markdown.images, "response.markdown.images", ["skip", "alt"] as const),
      },
    },
    transport: enumValue(raw.transport ?? defaults.transport, "transport", ["auto", "http", "cli"] as const),
    voice: {
      speakerId: string(voice.speakerId ?? defaults.voice.speakerId, "voice.speakerId", true),
      speakerMode: enumValue(voice.speakerMode ?? defaults.voice.speakerMode, "voice.speakerMode", ["embedding", "reference"] as const),
      cliLanguage: string(voice.cliLanguage ?? defaults.voice.cliLanguage, "voice.cliLanguage"),
      cliName: string(voice.cliName ?? defaults.voice.cliName, "voice.cliName"),
    },
    zonos: {
      language: string(zonos.language ?? defaults.zonos.language, "zonos.language"),
      textNormalization: boolean(zonos.textNormalization ?? defaults.zonos.textNormalization, "zonos.textNormalization"),
      maxFrames: integer(zonos.maxFrames ?? defaults.zonos.maxFrames, "zonos.maxFrames", 1, 9000),
      speakingRate: nullableNumber(zonos.speakingRate === undefined ? defaults.zonos.speakingRate : zonos.speakingRate, "zonos.speakingRate", 0.1, 100),
      maxSpeakingRate: number(zonos.maxSpeakingRate ?? defaults.zonos.maxSpeakingRate, "zonos.maxSpeakingRate", 0.1, 100),
      loudness: nullableNumber(zonos.loudness === undefined ? defaults.zonos.loudness : zonos.loudness, "zonos.loudness", -60, 0),
      fmax: nullableNumber(zonos.fmax === undefined ? defaults.zonos.fmax : zonos.fmax, "zonos.fmax", 1000, 48000),
      headroomDb: number(zonos.headroomDb ?? defaults.zonos.headroomDb, "zonos.headroomDb", 0, 24),
      silencePrefillFrames: integer(zonos.silencePrefillFrames ?? defaults.zonos.silencePrefillFrames, "zonos.silencePrefillFrames", 0, 30),
      seed: seedValue === null ? null : integer(seedValue, "zonos.seed", 0, 4294967295),
      controls: controls(zonos.controls ?? defaults.zonos.controls),
    },
    http: {
      baseUrl: baseUrl.replace(/\/+$/, ""),
      tokenEnv: string(http.tokenEnv ?? defaults.http.tokenEnv, "http.tokenEnv", true),
      healthTimeoutMs: integer(http.healthTimeoutMs ?? defaults.http.healthTimeoutMs, "http.healthTimeoutMs", 1, 60000),
      requestTimeoutMs: integer(http.requestTimeoutMs ?? defaults.http.requestTimeoutMs, "http.requestTimeoutMs", 1, 3600000),
      request: httpRequest(http.request ?? defaults.http.request),
    },
    cli: {
      path: string(cli.path ?? defaults.cli.path, "cli.path", true),
      timeoutMs: integer(cli.timeoutMs ?? defaults.cli.timeoutMs, "cli.timeoutMs", 1, 3600000),
      args: validateCliArgs(cli.args ?? defaults.cli.args),
    },
    playback: {
      command: string(playback.command ?? defaults.playback.command, "playback.command"),
      args: stringArray(playback.args ?? defaults.playback.args, "playback.args"),
      onNewResponse: enumValue(playback.onNewResponse ?? defaults.playback.onNewResponse, "playback.onNewResponse", ["interrupt", "enqueue"] as const),
      onNewRun: enumValue(playback.onNewRun ?? defaults.playback.onNewRun, "playback.onNewRun", ["interrupt", "continue"] as const),
      onDisable: enumValue(playback.onDisable ?? defaults.playback.onDisable, "playback.onDisable", ["immediate", "finish-response"] as const),
      onAbort: enumValue(playback.onAbort ?? defaults.playback.onAbort, "playback.onAbort", ["interrupt", "continue"] as const),
    },
  };
  return config;
}

function environmentOverrides(config: PiZonosConfig, env: NodeJS.ProcessEnv): PiZonosConfig {
  const updated = structuredClone(config);
  if (env.PI_ZONOS3_TTS_ENABLED !== undefined) {
    const value = env.PI_ZONOS3_TTS_ENABLED.toLowerCase();
    if (!['1', '0', 'true', 'false'].includes(value)) throw new Error("PI_ZONOS3_TTS_ENABLED must be 0, 1, true, or false");
    updated.enabled = value === "1" || value === "true";
  }
  if (env.PI_ZONOS3_TTS_TRANSPORT) updated.transport = env.PI_ZONOS3_TTS_TRANSPORT as TransportPreference;
  if (env.PI_ZONOS3_TTS_BASE_URL) updated.http.baseUrl = env.PI_ZONOS3_TTS_BASE_URL;
  if (env.PI_ZONOS3_TTS_CLI) updated.cli.path = env.PI_ZONOS3_TTS_CLI;
  if (env.PI_ZONOS3_TTS_PLAYER) updated.playback.command = env.PI_ZONOS3_TTS_PLAYER;
  return updated;
}

export function loadConfig(path = resolveConfigPath(), env: NodeJS.ProcessEnv = process.env): PiZonosConfig {
  const raw = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as unknown : {};
  return normalizeConfig(environmentOverrides(normalizeConfig(raw), env));
}

export function saveConfig(config: PiZonosConfig, path = resolveConfigPath()): PiZonosConfig {
  const normalized = normalizeConfig(config);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
  chmodSync(path, 0o600);
  return normalized;
}
