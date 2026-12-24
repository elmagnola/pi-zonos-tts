import type { PiZonosConfig } from "./config.ts";
import { WavPlayback } from "./playback.ts";
import { prepareSpeech } from "./speech-text.ts";
import { appendTrailingSilence, hasAbruptEnd, isSuspiciouslyShortWav, prependSilence } from "./zonos/wav.ts";
import { guardedSpeakingRate } from "./zonos/options.ts";
import type { SynthesisResult } from "./zonos/types.ts";
import { ZonosClient } from "./zonos/client.ts";
import { isAbortError } from "./zonos/types.ts";

export type SpeechState = "idle" | "synthesizing" | "playing";

const MAX_PENDING_JOBS = 32;

export interface QueueSnapshot {
  state: SpeechState;
  pending: number;
  activeJob: number | null;
  lastTransport: "http" | "cli" | null;
  lastError: string | null;
}

export interface SpeakOptions {
  test?: boolean;
  // Streaming blocks of one response must never interrupt each other.
  enqueue?: boolean;
}

export interface SpeechQueueHooks {
  onState: (snapshot: QueueSnapshot) => void;
  onWarning: (message: string) => void;
  onError: (message: string) => void;
}

interface SpeechJob {
  id: number;
  epoch: number;
  text: string;
  config: PiZonosConfig;
  cancelled: boolean;
}

interface ActiveJob {
  job: SpeechJob;
  controller: AbortController;
}

export class SpeechQueue {
  private jobs: SpeechJob[] = [];
  private active: ActiveJob | null = null;
  private draining = false;
  private disposed = false;
  private nextId = 1;
  private epoch = 0;
  private state: SpeechState = "idle";
  private lastError: string | null = null;
  private readonly getConfig: () => PiZonosConfig;
  private readonly client: ZonosClient;
  private readonly playback: WavPlayback;
  private readonly hooks: SpeechQueueHooks;

  constructor(
    getConfig: () => PiZonosConfig,
    client: ZonosClient,
    playback: WavPlayback,
    hooks: SpeechQueueHooks,
  ) {
    this.getConfig = getConfig;
    this.client = client;
    this.playback = playback;
    this.hooks = hooks;
  }

  get snapshot(): QueueSnapshot {
    return {
      state: this.state,
      pending: this.jobs.length,
      activeJob: this.active?.job.id ?? null,
      lastTransport: this.client.lastTransport,
      lastError: this.lastError,
    };
  }

  speak(text: string, options: SpeakOptions = {}): boolean {
    const config = this.getConfig();
    if (this.disposed || (!config.enabled && !options.test) || !text.trim()) return false;
    if (!options.enqueue && config.playback.onNewResponse === "interrupt") this.cancelAll();
    if (this.jobs.length >= MAX_PENDING_JOBS) {
      const dropped = this.jobs.shift();
      if (dropped) dropped.cancelled = true;
      this.hooks.onWarning("Speech queue is full; dropped the oldest pending response");
    }
    this.jobs.push({
      id: this.nextId++,
      epoch: this.epoch,
      text,
      config: structuredClone(config),
      cancelled: false,
    });
    this.lastError = null;
    void this.drain();
    return true;
  }

  cancelAll(): void {
    this.epoch += 1;
    for (const job of this.jobs) job.cancelled = true;
    this.jobs = [];
    if (this.active) {
      this.active.job.cancelled = true;
      this.active.controller.abort();
    }
    this.setState("idle");
  }

  finishResponse(): void {
    for (const job of this.jobs) job.cancelled = true;
    this.jobs = [];
  }

  dispose(): void {
    this.disposed = true;
    this.cancelAll();
  }

  private async synthesizeWithGuard(
    text: string,
    config: PiZonosConfig,
    signal: AbortSignal,
    attempts: number,
  ): Promise<SynthesisResult & { tooShort: boolean }> {
    let best: (SynthesisResult & { tooShort: boolean }) | undefined;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      const attemptConfig = structuredClone(config);
      if (attempt > 0) {
        attemptConfig.zonos.seed = attempt === 1
          ? null
          : ((config.zonos.seed ?? 7) + 1000) % 4294967296;
      }
      const candidate = await this.client.synthesize(text, attemptConfig, signal);
      const tooShort = isSuspiciouslyShortWav(candidate.wav, text, guardedSpeakingRate(text, attemptConfig))
        || hasAbruptEnd(candidate.wav);
      if (!best || candidate.wav.length > best.wav.length) best = { ...candidate, tooShort };
      if (!tooShort) return { ...candidate, tooShort: false };
    }
    return best!;
  }

  private setState(state: SpeechState): void {
    this.state = state;
    this.hooks.onState(this.snapshot);
  }

  private current(job: SpeechJob, signal: AbortSignal): boolean {
    return !job.cancelled && job.epoch === this.epoch && !signal.aborted && !this.disposed;
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.jobs.length) {
        const job = this.jobs.shift()!;
        if (job.cancelled || job.epoch !== this.epoch) continue;
        const controller = new AbortController();
        this.active = { job, controller };
        const warned = new Set<string>();
        const warn = (message: string) => {
          if (warned.has(message)) return;
          warned.add(message);
          this.hooks.onWarning(message);
        };

        try {
          const prepared = prepareSpeech(job.text, job.config.response);
          if (prepared.truncated) warn(`Speech text truncated to ${job.config.response.maxCharacters} characters`);
          let pendingHeading: { text: string; pauseAfterMs: number } | null = null;
          for (let index = 0; index < prepared.chunks.length; index += 1) {
            const chunk = prepared.chunks[index];
            if (!this.current(job, controller.signal)) break;
            let synthesisText = chunk.text;
            let leadingPauseMs = 0;
            if (pendingHeading) {
              synthesisText = `${pendingHeading.text} ${chunk.text}`;
              leadingPauseMs = pendingHeading.pauseAfterMs;
              pendingHeading = null;
            }
            this.setState("synthesizing");
            const result = await this.synthesizeWithGuard(synthesisText, job.config, controller.signal, chunk.isHeading ? 2 : 3);
            if (!this.current(job, controller.signal)) break;
            for (const warning of result.warnings) warn(warning);
            if (result.tooShort && chunk.isHeading && index + 1 < prepared.chunks.length) {
              // One- and two-word headings often hit immediate EOS; merge into the next chunk.
              pendingHeading = { text: chunk.text, pauseAfterMs: chunk.pauseAfterMs };
              continue;
            }
            if (result.wav.length <= 44) {
              warn("Skipped a near-silent Zonos response chunk");
              continue;
            }
            this.setState("playing");
            await this.playback.play(
              prependSilence(
                appendTrailingSilence(result.wav, job.config.response.tailSilenceMs + chunk.pauseAfterMs),
                Math.max(leadingPauseMs, job.config.response.leadSilenceMs),
              ),
              job.config.playback,
              controller.signal,
            );
          }
        } catch (error) {
          if (!isAbortError(error) && !controller.signal.aborted && !job.cancelled) {
            this.lastError = (error instanceof Error ? error.message : String(error)).slice(0, 500);
            this.hooks.onError(this.lastError);
          }
        } finally {
          if (this.active?.job === job) this.active = null;
          this.setState("idle");
        }
      }
    } finally {
      this.draining = false;
      if (this.jobs.length && !this.disposed) void this.drain();
    }
  }
}
