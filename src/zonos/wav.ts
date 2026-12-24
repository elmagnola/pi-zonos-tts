export function wavByteLimit(maxFrames: number): number {
  return Math.min(64 * 1024 * 1024, Math.ceil(44100 * 2 * (maxFrames / 15 + 5)) + 1024 * 1024);
}

// Zonos emits 16-bit mono 44.1 kHz WAV with a fixed 44-byte header.
// Padding with zeros gives real section pauses and lets pipe-based players drain.
function padSilence(wav: Buffer, milliseconds: number, leading: boolean): Buffer {
  if (milliseconds <= 0 || wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 36, 40) !== "data") return wav;
  const extra = Math.floor(44100 * 2 * (milliseconds / 1000));
  const output = Buffer.alloc(wav.length + extra);
  if (leading) {
    wav.copy(output, 0, 0, 44);
    wav.copy(output, 44 + extra, 44);
  } else {
    wav.copy(output, 0);
  }
  output.writeUInt32LE(output.length - 8, 4);
  output.writeUInt32LE(wav.readUInt32LE(40) + extra, 40);
  return output;
}

export function appendTrailingSilence(wav: Buffer, milliseconds: number): Buffer {
  return padSilence(wav, milliseconds, false);
}

export function prependSilence(wav: Buffer, milliseconds: number): Buffer {
  return padSilence(wav, milliseconds, true);
}

export function isSuspiciouslyShortWav(wav: Buffer, text: string, speakingRate: number | null = null): boolean {
  if (wav.length <= 44) return true;
  const seconds = (wav.length - 44) / 88200;
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const secondsPerWord = speakingRate === null
    ? 0.32
    : Math.max(0.16, Math.min(0.5, 0.5 - 0.02 * speakingRate));
  return seconds < Math.max(0.2, words * secondsPerWord);
}

// Zonos normally leaves a quiet tail before EOS; a loud final 40 ms means the
// model stopped mid-phoneme. Assumes 16-bit mono 44.1 kHz WAV like padSilence.
const ABRUPT_END_RMS = 0.05;
export function hasAbruptEnd(wav: Buffer): boolean {
  const windowBytes = Math.floor(44100 * 2 * 0.04);
  if (wav.length < 44 + windowBytes) return false;
  let sum = 0;
  for (let offset = wav.length - windowBytes; offset < wav.length; offset += 2) {
    const sample = wav.readInt16LE(offset);
    sum += sample * sample;
  }
  return Math.sqrt(sum / (windowBytes / 2)) / 32768 > ABRUPT_END_RMS;
}

export function validateWav(wav: Buffer, maxFrames: number): Buffer {
  if (wav.length <= 44) throw new Error("Zonos returned an empty WAV");
  if (wav.length > wavByteLimit(maxFrames)) throw new Error(`WAV exceeds the configured size bound (${wavByteLimit(maxFrames)} bytes)`);
  if (wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Zonos returned invalid RIFF/WAVE data");
  }
  return wav;
}

export async function readBoundedWav(response: Response, maxFrames: number): Promise<Buffer> {
  const limit = wavByteLimit(maxFrames);
  const declared = Number(response.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > limit) throw new Error(`WAV exceeds the configured size bound (${limit} bytes)`);
  if (!response.body) throw new Error("Zonos returned an empty response body");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      throw new Error(`WAV exceeds the configured size bound (${limit} bytes)`);
    }
    chunks.push(Buffer.from(value));
  }
  return validateWav(Buffer.concat(chunks, total), maxFrames);
}
