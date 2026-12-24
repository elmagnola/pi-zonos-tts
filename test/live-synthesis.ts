import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { freshDefaultConfig, type TransportPreference } from "../src/config.ts";
import { ZonosClient } from "../src/zonos/client.ts";

const output = process.env.PI_ZONOS3_TTS_LIVE_OUTPUT || join(process.cwd(), ".test-tmp", "live");
process.env.TMPDIR ||= join(process.cwd(), ".test-tmp");
await mkdir(output, { recursive: true });
await mkdir(process.env.TMPDIR, { recursive: true });

const requested = process.argv[2] ?? "both";
if (!['http', 'cli', 'both'].includes(requested)) throw new Error("Usage: test:live [http|cli|both]");
const transports: TransportPreference[] = requested === "both" ? ["http", "cli"] : [requested as TransportPreference];
const client = new ZonosClient();

for (const transport of transports) {
  const config = freshDefaultConfig();
  config.transport = transport;
  // The CLI fallback is unconfigured by default; the live test needs a launcher.
  config.cli.path = process.env.PI_ZONOS3_TTS_CLI || "zonos3";
  const result = await client.synthesize(
    "Pi Zonos three extension implementation smoke test.",
    config,
    AbortSignal.timeout(config.http.requestTimeoutMs),
  );
  const path = join(output, `implementation-${transport}.wav`);
  await writeFile(path, result.wav);
  console.log(JSON.stringify({ requested: transport, used: result.transport, bytes: result.wav.length, path, warnings: result.warnings }));
}
