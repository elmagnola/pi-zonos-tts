import { existsSync, readdirSync, realpathSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { freshDefaultConfig, loadConfig, resolveConfigPath, saveConfig, type PiZonosConfig, type ResponseMode, type TransportPreference } from "./config.ts";
import { setConfigValue, unsetConfigValue } from "./config-edit.ts";
import { ResponseCapture, type CaptureMessage, type StreamUpdate } from "./response-capture.ts";
import { extractAskQuestions } from "./ask-question.ts";
import { SpeechQueue, type QueueSnapshot } from "./speech-queue.ts";
import { WavPlayback } from "./playback.ts";
import { ZonosClient } from "./zonos/client.ts";
import type { Speaker } from "./zonos/types.ts";
import { cliParityWarnings } from "./zonos/options.ts";

const STATUS_KEY = "zonos3-tts";

export class ExtensionController {
  config: PiZonosConfig;
  readonly configPath: string;
  readonly capture = new ResponseCapture();
  readonly client = new ZonosClient();
  readonly queue: SpeechQueue;
  private context: ExtensionContext | undefined;
  private startupError: string | null = null;
  private registrationError: string | null = null;
  private lastWarningAt = 0;
  private lastErrorAt = 0;
  private runMode: ResponseMode;
  private runIncludeTruncated: boolean;

  constructor() {
    this.configPath = resolveConfigPath();
    let loaded: PiZonosConfig;
    try {
      loaded = loadConfig(this.configPath);
    } catch (error) {
      this.startupError = error instanceof Error ? error.message : String(error);
      loaded = freshDefaultConfig();
    }
    this.config = loaded;
    this.runMode = loaded.response.mode;
    this.runIncludeTruncated = loaded.response.includeTruncated;
    this.queue = new SpeechQueue(() => this.config, this.client, new WavPlayback(), {
      onState: () => this.updateStatus(),
      onWarning: (message) => this.warning(message),
      onError: (message) => this.error(message),
    });
  }

  setContext(ctx: ExtensionContext): void {
    this.context = ctx;
  }

  reportRegistrationError(message: string): void {
    this.registrationError = message;
  }

  sessionStart(ctx: ExtensionContext): void {
    this.setContext(ctx);
    this.queue.cancelAll();
    this.capture.startRun();
    try {
      this.config = loadConfig(this.configPath);
      this.startupError = null;
    } catch (error) {
      this.startupError = error instanceof Error ? error.message : String(error);
    }
    this.runMode = this.config.response.mode;
    this.runIncludeTruncated = this.config.response.includeTruncated;
    if (this.startupError) this.error(this.startupError);
    if (this.registrationError) this.warning(this.registrationError);
    this.updateStatus();
  }

  agentStart(ctx: ExtensionContext): void {
    this.setContext(ctx);
    this.capture.startRun();
    this.runMode = this.config.response.mode;
    this.runIncludeTruncated = this.config.response.includeTruncated;
    if (this.config.playback.onNewRun === "interrupt") this.queue.cancelAll();
  }

  messageStart(event: { message?: CaptureMessage }, ctx: ExtensionContext): void {
    this.setContext(ctx);
    if (event.message?.role === "assistant") this.capture.startAssistantMessage();
  }

  messageUpdate(event: StreamUpdate, ctx: ExtensionContext): void {
    this.setContext(ctx);
    if (this.runMode !== "all-text") return;
    const text = this.capture.extractTextEndBlock(event);
    if (text) this.queue.speak(text, { enqueue: true });
  }

  messageEnd(message: CaptureMessage, ctx: ExtensionContext): void {
    this.setContext(ctx);
    // Providers without text_end updates still speak finalized text here.
    if (this.runMode !== "all-text" || this.capture.hasLiveTextEnd) return;
    const text = this.capture.extractStreaming(message, this.runIncludeTruncated);
    if (text) this.queue.speak(text, { enqueue: true });
  }

  agentEnd(messages: readonly CaptureMessage[], ctx: ExtensionContext): void {
    this.setContext(ctx);
    this.capture.capture(messages);
  }

  // Questions are spoken as they are posed, before the answer is chosen.
  toolCall(event: { toolName?: string; input?: unknown }, ctx: ExtensionContext): void {
    this.setContext(ctx);
    if (event.toolName !== "ask_question" || !this.config.response.speakQuestions) return;
    const questions = extractAskQuestions(event.input);
    if (questions.length) this.queue.speak(questions.join("\n"));
  }

  agentSettled(aborted: boolean, ctx: ExtensionContext): void {
    this.setContext(ctx);
    if (aborted) {
      this.capture.clear();
      if (this.config.playback.onAbort === "interrupt") this.queue.cancelAll();
      return;
    }
    if (this.runMode !== "all-text") {
      const text = this.capture.extract(this.runMode, this.runIncludeTruncated);
      if (text) this.queue.speak(text);
    }
    this.capture.clear();
  }

  shutdown(ctx: ExtensionContext): void {
    this.setContext(ctx);
    this.queue.dispose();
    this.capture.clear();
    ctx.ui.setStatus(STATUS_KEY, undefined);
    this.context = undefined;
  }

  setEnabled(enabled: boolean): void {
    this.persist({ ...this.config, enabled });
    if (!enabled) {
      if (this.config.playback.onDisable === "immediate") this.queue.cancelAll();
      else this.queue.finishResponse();
    }
    this.updateStatus();
  }

  toggle(): boolean {
    this.setEnabled(!this.config.enabled);
    return this.config.enabled;
  }

  stop(): void {
    this.queue.cancelAll();
    this.updateStatus();
  }

  test(text: string): boolean {
    return this.queue.speak(text, { test: true });
  }

  setMode(mode: ResponseMode): void {
    this.persist(setConfigValue(this.config, "response.mode", mode));
  }

  setTransport(transport: TransportPreference): void {
    this.persist(setConfigValue(this.config, "transport", transport));
  }

  setShortcut(shortcut: string): void {
    this.persist(setConfigValue(this.config, "shortcut", shortcut));
  }

  setValue(path: string, value: unknown): void {
    this.persist(setConfigValue(this.config, path, value));
  }

  unsetValue(path: string): void {
    this.persist(unsetConfigValue(this.config, path));
  }

  setPlayer(command: string, args: string[]): void {
    const updated = structuredClone(this.config);
    updated.playback.command = command;
    updated.playback.args = args;
    this.persist(updated);
  }

  async selectVoice(query: string, ctx: ExtensionContext): Promise<void> {
    const speakers = await this.client.speakers(this.config);
    const needle = query.trim().toLowerCase();
    const matches = speakers.filter((speaker) => !needle || `${speaker.id} ${speaker.label} ${speaker.original_name}`.toLowerCase().includes(needle));
    if (!matches.length) throw new Error("No Zonos speaker matches that query");
    let speaker = matches[0];
    if (matches.length > 1) {
      if (!ctx.hasUI) throw new Error("Speaker query is ambiguous; provide a more specific ID or label");
      const options = matches.map((item) => `${item.label} — ${item.id}`);
      const choice = await ctx.ui.select("Choose Zonos speaker", options);
      if (!choice) return;
      speaker = matches[options.indexOf(choice)];
    }

    const updated = structuredClone(this.config);
    updated.voice.speakerId = speaker.id;
    updated.voice.speakerMode = this.preferredMode(speaker, updated.voice.speakerMode);
    const cliVoice = this.resolveCliVoice(speaker, updated.cli.path);
    if (cliVoice) {
      updated.voice.cliLanguage = cliVoice.language;
      updated.voice.cliName = cliVoice.name;
    }
    this.persist(updated);
    const mappingHint = cliVoice || !updated.cli.path ? "" : " CLI voice mapping needs manual configuration.";
    this.notify(`Voice set to ${speaker.label} (${speaker.id}).${mappingHint}`, mappingHint ? "warning" : "info");
  }

  async showStatus(ctx: ExtensionContext): Promise<void> {
    this.setContext(ctx);
    const healthy = await this.client.http.healthy(this.config);
    const snapshot = this.queue.snapshot;
    const lines = [
      `TTS: ${this.config.enabled ? "enabled" : "disabled"}`,
      `Mode: ${this.config.response.mode}`,
      `Shortcut: ${this.config.shortcut}`,
      `Transport: ${this.config.transport}; server ${healthy ? "healthy" : "unavailable"}; last ${snapshot.lastTransport ?? "none"}`,
      `Playback: ${snapshot.state}; active job ${snapshot.activeJob ?? "none"}; pending ${snapshot.pending}`,
      `Voice: ${this.config.voice.speakerId || "server default"} (${this.config.voice.speakerMode})`,
      `Speaking rate: ${this.config.zonos.speakingRate ?? "default"} (safe cap ${this.config.zonos.maxSpeakingRate})`,
      `CLI voice: ${this.config.voice.cliLanguage}/${this.config.voice.cliName}`,
      this.config.cli.path ? undefined : "CLI fallback: not configured (cli.path is empty)",
      ...(this.config.transport === "http" ? [] : cliParityWarnings(this.config).map((warning) => `Warning: ${warning}`)),
      `Config: ${this.configPath}`,
      snapshot.lastError ? `Last error: ${snapshot.lastError}` : undefined,
      this.startupError ? `Config warning: ${this.startupError}` : undefined,
      this.registrationError ? `Shortcut warning: ${this.registrationError}` : undefined,
    ].filter((line): line is string => Boolean(line));
    this.notify(lines.join("\n"), "info");
  }

  notify(message: string, kind: "info" | "warning" | "error" = "info"): void {
    if (this.context?.hasUI) this.context.ui.notify(message, kind);
  }

  private persist(config: PiZonosConfig): void {
    this.config = saveConfig(config, this.configPath);
    this.startupError = null;
    this.updateStatus();
  }

  private preferredMode(speaker: Speaker, current: "embedding" | "reference"): "embedding" | "reference" {
    if (speaker.speaker_modes.includes(current)) return current;
    if (speaker.speaker_modes.includes("embedding")) return "embedding";
    return speaker.speaker_modes[0] ?? "embedding";
  }

  private resolveCliVoice(speaker: Speaker, cliPath: string): { language: string; name: string } | null {
    if (!cliPath) return null;
    try {
      const name = basename(speaker.original_name, extname(speaker.original_name));
      const root = dirname(realpathSync(cliPath));
      const voices = join(root, "servers", "ggml", "gguf", "voices");
      for (const entry of readdirSync(voices, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(voices, entry.name, `${name}.embedding.npy`))) {
          return { language: entry.name, name };
        }
      }
    } catch {}
    return null;
  }

  private updateStatus(): void {
    if (!this.context?.hasUI) return;
    const snapshot: QueueSnapshot = this.queue.snapshot;
    const status = !this.config.enabled
      ? `tts: off${snapshot.activeJob ? " (finishing)" : ""}`
      : snapshot.state === "idle" ? "tts: on" : `tts: ${snapshot.state === "synthesizing" ? "synth" : "play"}`;
    this.context.ui.setStatus(STATUS_KEY, status);
  }

  private warning(message: string): void {
    const now = Date.now();
    if (now - this.lastWarningAt > 10000) {
      this.lastWarningAt = now;
      this.notify(message, "warning");
    }
  }

  private error(message: string): void {
    const now = Date.now();
    if (now - this.lastErrorAt > 5000) {
      this.lastErrorAt = now;
      this.notify(message.slice(0, 500), "error");
    }
    this.updateStatus();
  }
}
