import type { PiZonosConfig } from "../config.ts";
import { CliZonosTransport } from "./cli.ts";
import { HttpZonosTransport, HttpError } from "./http.ts";
import { cliParityWarnings } from "./options.ts";
import { isAbortError, type Speaker, type SynthesisResult } from "./types.ts";

export class ZonosClient {
  readonly http = new HttpZonosTransport();
  readonly cli = new CliZonosTransport();
  lastTransport: "http" | "cli" | null = null;

  async synthesize(text: string, config: PiZonosConfig, signal: AbortSignal): Promise<SynthesisResult> {
    if (config.transport === "cli") {
      const wav = await this.cli.synthesize(text, config, signal);
      this.lastTransport = "cli";
      return { wav, transport: "cli", warnings: cliParityWarnings(config) };
    }

    if (config.transport === "http") {
      const wav = await this.http.synthesize(text, config, signal);
      this.lastTransport = "http";
      return { wav, transport: "http", warnings: [] };
    }

    const warnings: string[] = [];
    let failure = "HTTP server unavailable";
    if (await this.http.healthy(config)) {
      try {
        const wav = await this.http.synthesize(text, config, signal);
        this.lastTransport = "http";
        return { wav, transport: "http", warnings };
      } catch (error) {
        if (isAbortError(error) || signal.aborted) throw error;
        if (error instanceof HttpError && !error.retryable) throw error;
        failure = error instanceof Error ? error.message : String(error);
      }
    }
    // Auto transport is HTTP-only when no CLI launcher is configured.
    if (!config.cli.path) {
      throw new Error(`Zonos synthesis failed (${failure.slice(0, 300)}) and cli.path is not configured`);
    }
    warnings.push(`${failure.slice(0, 300)}; used CLI fallback`);

    const wav = await this.cli.synthesize(text, config, signal);
    this.lastTransport = "cli";
    warnings.push(...cliParityWarnings(config));
    return { wav, transport: "cli", warnings };
  }

  speakers(config: PiZonosConfig, signal?: AbortSignal): Promise<Speaker[]> {
    return this.http.speakers(config, signal);
  }
}
