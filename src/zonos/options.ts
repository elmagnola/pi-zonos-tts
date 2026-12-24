import type { PiZonosConfig } from "../config.ts";

export function buildHttpRequest(text: string, config: PiZonosConfig): Record<string, unknown> {
  const conditionValues: Record<string, number> = {};
  if (config.zonos.speakingRate !== null) conditionValues.speaking_rate = config.zonos.speakingRate;
  if (config.zonos.loudness !== null) conditionValues.loudness = config.zonos.loudness;
  if (config.zonos.fmax !== null) conditionValues.fmax = config.zonos.fmax;
  // No speaker configured: omit both fields so the server picks its own default.
  const speaker = config.voice.speakerId
    ? { speaker_embedding_id: config.voice.speakerId, speaker_mode: config.voice.speakerMode }
    : {};

  return {
    ...config.http.request,
    text,
    stream: false,
    format: "wav",
    language: config.zonos.language,
    text_normalization: config.zonos.textNormalization,
    max_tokens: config.zonos.maxFrames,
    ...speaker,
    headroom_db: config.zonos.headroomDb,
    silence_prefill_frames: config.zonos.silencePrefillFrames,
    ...(config.zonos.seed === null ? {} : { seed: config.zonos.seed }),
    ...(Object.keys(conditionValues).length ? { condition_values: conditionValues } : {}),
    ...(Object.keys(config.zonos.controls).length ? { controls: config.zonos.controls } : {}),
  };
}

export function buildCliArgs(config: PiZonosConfig, inputPath: string, outputPath: string): string[] {
  const args = [
    ...config.cli.args,
    "--voice-language", config.voice.cliLanguage,
    "--voice-name", config.voice.cliName,
    "--max-frames", String(config.zonos.maxFrames),
    "--headroom-db", String(config.zonos.headroomDb),
    "--silence-prefill", String(config.zonos.silencePrefillFrames),
  ];
  if (config.zonos.speakingRate !== null) args.push("--speaking-rate", String(config.zonos.speakingRate));
  if (config.zonos.loudness !== null) args.push("--loudness", String(config.zonos.loudness));
  if (config.zonos.fmax !== null) args.push("--fmax", String(config.zonos.fmax));
  if (config.zonos.seed !== null) args.push("--seed", String(config.zonos.seed));
  for (const [control, dose] of Object.entries(config.zonos.controls)) {
    args.push("--control", `${control}=${dose}`);
  }
  args.push("--output", outputPath, "--", inputPath);
  return args;
}

export function cliParityWarnings(config: PiZonosConfig): string[] {
  const warnings = [
    "CLI fallback uses the launcher/model language and text-normalization defaults",
  ];
  if (config.voice.speakerMode === "reference") {
    warnings.push("CLI fallback uses the launcher's speaker embedding; reference mode is HTTP-only");
  }
  const httpOnly = Object.keys(config.http.request);
  if (httpOnly.length) warnings.push(`HTTP-only options not applied by CLI: ${httpOnly.join(", ")}`);
  return warnings;
}
