import { spawn } from "node:child_process";
import type { PlaybackConfig } from "./config.ts";
import { abortError } from "./zonos/types.ts";

export class WavPlayback {
  async play(wav: Buffer, config: PlaybackConfig, signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw abortError();
    return new Promise<void>((resolve, reject) => {
      const child = spawn(config.command, [...config.args, "-"], {
        shell: false,
        stdio: ["pipe", "ignore", "pipe"],
      });
      let settled = false;
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => {
        stderr = `${stderr}${chunk.toString()}`.slice(-1000);
      });

      const cleanup = () => {
        signal.removeEventListener("abort", abort);
        clearTimeout(killTimer);
      };
      const finish = (error?: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (error) reject(error);
        else resolve();
      };
      const abort = () => {
        child.kill("SIGTERM");
        killTimer = setTimeout(() => child.kill("SIGKILL"), 2000);
        killTimer.unref();
      };
      let killTimer: NodeJS.Timeout | undefined;
      signal.addEventListener("abort", abort, { once: true });

      child.once("error", (error) => finish(new Error(`Could not start audio player: ${error.message}`)));
      child.once("close", (code) => {
        if (signal.aborted) finish(abortError());
        else if (code === 0) finish();
        else finish(new Error(`Audio player exited with code ${code ?? "unknown"}${stderr.trim() ? `: ${stderr.trim().slice(-300)}` : ""}`));
      });
      child.stdin.on("error", (error: NodeJS.ErrnoException) => {
        if (error.code !== "EPIPE" && !signal.aborted) {
          child.kill("SIGTERM");
          finish(new Error(`Could not send WAV to audio player: ${error.message}`));
        }
      });
      child.stdin.end(wav);
    });
  }
}
