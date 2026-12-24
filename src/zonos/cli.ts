import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PiZonosConfig } from "../config.ts";
import { buildCliArgs } from "./options.ts";
import { abortError, type ZonosTransport } from "./types.ts";
import { validateWav, wavByteLimit } from "./wav.ts";

function terminate(child: ReturnType<typeof spawn>): void {
  if (!child.pid || child.killed) return;
  try {
    if (process.platform === "win32") child.kill("SIGTERM");
    else process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  const timer = setTimeout(() => {
    try {
      if (process.platform === "win32") child.kill("SIGKILL");
      else process.kill(-child.pid!, "SIGKILL");
    } catch {}
  }, 2000);
  timer.unref();
}

export class CliZonosTransport implements ZonosTransport {
  async synthesize(text: string, config: PiZonosConfig, signal: AbortSignal): Promise<Buffer> {
    if (!config.cli.path) throw new Error("Zonos CLI path is not configured; set cli.path");
    const directory = await mkdtemp(join(tmpdir(), "pi-zonos3-tts-"));
    const inputPath = join(directory, "input.txt");
    const outputPath = join(directory, "output.wav");
    try {
      await writeFile(inputPath, text, { mode: 0o600 });
      const wav = await this.run(config, inputPath, outputPath, signal);
      return validateWav(wav, config.zonos.maxFrames);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async run(config: PiZonosConfig, inputPath: string, outputPath: string, signal: AbortSignal): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      if (signal.aborted) {
        reject(abortError());
        return;
      }
      const child = spawn(config.cli.path, buildCliArgs(config, inputPath, outputPath), {
        shell: false,
        detached: process.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.resume();
      child.stderr.resume();
      let timedOut = false;
      const abort = () => terminate(child);
      signal.addEventListener("abort", abort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        terminate(child);
      }, config.cli.timeoutMs);

      child.once("error", (error) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        reject(new Error(`Could not start Zonos CLI: ${error.message}`));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        if (signal.aborted) {
          reject(abortError());
          return;
        }
        if (timedOut) {
          reject(new Error(`Zonos CLI exceeded ${config.cli.timeoutMs} ms`));
          return;
        }
        if (code !== 0) {
          reject(new Error(`Zonos CLI exited with code ${code ?? "unknown"}`));
          return;
        }
        stat(outputPath).then((details) => {
          if (details.size > wavByteLimit(config.zonos.maxFrames)) {
            reject(new Error("Zonos CLI WAV exceeds the configured size bound"));
            return;
          }
          readFile(outputPath).then(resolve, () => reject(new Error("Zonos CLI did not produce a WAV")));
        }, () => reject(new Error("Zonos CLI did not produce a WAV")));
      });
    });
  }
}
