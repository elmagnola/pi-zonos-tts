import { freshDefaultConfig, normalizeConfig, type PiZonosConfig } from "./config.ts";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
// Single source of truth for `/tts set` and `/tts unset` completions.
export const STATIC_PATHS = new Set([
  "enabled", "shortcut", "transport",
  "response.mode", "response.includeTruncated", "response.maxCharacters", "response.chunkCharacters", "response.overflow",
  "response.closeSentences", "response.leadSilenceMs", "response.tailSilenceMs", "response.sectionPauseMs", "response.speakQuestions",
  "response.markdown.fencedCode", "response.markdown.inlineCode", "response.markdown.links", "response.markdown.images",
  "voice.speakerId", "voice.speakerMode", "voice.cliLanguage", "voice.cliName",
  "zonos.language", "zonos.textNormalization", "zonos.maxFrames", "zonos.speakingRate", "zonos.maxSpeakingRate", "zonos.loudness",
  "zonos.fmax", "zonos.headroomDb", "zonos.silencePrefillFrames", "zonos.seed",
  "http.baseUrl", "http.tokenEnv", "http.healthTimeoutMs", "http.requestTimeoutMs",
  "cli.path", "cli.timeoutMs", "cli.args",
  "playback.command", "playback.args", "playback.onNewResponse", "playback.onNewRun",
  "playback.onDisable", "playback.onAbort",
]);

function parts(path: string): string[] {
  const segments = path.split(".");
  if (!path || segments.some((segment) => !segment || FORBIDDEN_SEGMENTS.has(segment))) {
    throw new Error(`Unsafe configuration path: ${path}`);
  }
  return segments;
}

function getPath(config: unknown, segments: string[]): unknown {
  let current = config;
  for (const segment of segments) {
    if (!current || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function setPath(config: PiZonosConfig, segments: string[], value: unknown): void {
  let current = config as unknown as Record<string, unknown>;
  for (const segment of segments.slice(0, -1)) {
    const next = current[segment];
    if (!next || typeof next !== "object" || Array.isArray(next)) {
      throw new Error(`Invalid configuration path: ${segments.join(".")}`);
    }
    current = next as Record<string, unknown>;
  }
  current[segments.at(-1)!] = value;
}

function dynamicPath(path: string): { kind: "control" | "request"; key: string } | null {
  if (path.startsWith("zonos.controls.")) {
    return { kind: "control", key: path.slice("zonos.controls.".length) };
  }
  if (path.startsWith("http.request.")) {
    return { kind: "request", key: path.slice("http.request.".length) };
  }
  return null;
}

export function setConfigValue(config: PiZonosConfig, path: string, value: unknown): PiZonosConfig {
  const updated = structuredClone(config);
  const dynamic = dynamicPath(path);
  if (dynamic) {
    if (!dynamic.key || dynamic.key.split(".").some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
      throw new Error(`Unsafe configuration path: ${path}`);
    }
    if (dynamic.kind === "control") updated.zonos.controls[dynamic.key] = value as number;
    else updated.http.request[dynamic.key] = value;
  } else {
    if (!STATIC_PATHS.has(path)) throw new Error(`Setting is not allowlisted: ${path}`);
    setPath(updated, parts(path), value);
  }
  return normalizeConfig(updated);
}

export function unsetConfigValue(config: PiZonosConfig, path: string): PiZonosConfig {
  const updated = structuredClone(config);
  const dynamic = dynamicPath(path);
  if (dynamic) {
    if (!dynamic.key || dynamic.key.split(".").some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
      throw new Error(`Unsafe configuration path: ${path}`);
    }
    if (dynamic.kind === "control") delete updated.zonos.controls[dynamic.key];
    else delete updated.http.request[dynamic.key];
    return normalizeConfig(updated);
  }
  if (!STATIC_PATHS.has(path)) throw new Error(`Setting is not allowlisted: ${path}`);
  const segments = parts(path);
  const defaultValue = getPath(freshDefaultConfig(), segments);
  if (defaultValue === undefined) throw new Error(`Setting has no default to restore: ${path}`);
  setPath(updated, segments, structuredClone(defaultValue));
  return normalizeConfig(updated);
}
