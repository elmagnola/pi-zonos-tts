import type { PiZonosConfig } from "../config.ts";

export interface SynthesisResult {
  wav: Buffer;
  transport: "http" | "cli";
  warnings: string[];
}

export interface Speaker {
  id: string;
  label: string;
  original_name: string;
  speaker_modes: Array<"embedding" | "reference">;
  [key: string]: unknown;
}

export interface ZonosTransport {
  synthesize(text: string, config: PiZonosConfig, signal: AbortSignal): Promise<Buffer>;
}

export function abortError(): Error {
  const error = new Error("Speech work was cancelled");
  error.name = "AbortError";
  return error;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}
