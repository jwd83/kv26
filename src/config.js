import os from "node:os";
import { existsSync } from "node:fs";
import path from "node:path";

import dotenv from "dotenv";

const KOKORO_DTYPES = new Set(["fp32", "fp16", "q8", "q4", "q4f16"]);
const SUPERTONIC_MODELS = new Set(["supertonic", "supertonic-2", "supertonic-3"]);
const SUPPORTED_TTS_ENGINES = new Set(["supertonic", "kokoro", "piper", "espeak"]);

export function loadSettings() {
  dotenv.config({ quiet: true });

  const ttsEngine = optionalString("TTS_ENGINE", "supertonic").toLowerCase();
  if (!SUPPORTED_TTS_ENGINES.has(ttsEngine)) {
    throw new Error(`TTS_ENGINE must be one of: ${[...SUPPORTED_TTS_ENGINES].sort().join(", ")}`);
  }

  const settings = {
    discordToken: requiredString("DISCORD_TOKEN"),
    commandGuildId: optionalString("DISCORD_GUILD_ID", null),
    discordDaveEncryption: optionalBoolean("DISCORD_DAVE_ENCRYPTION", true),
    ttsEngine,
    supertonicPythonExecutable: optionalExecutable("SUPERTONIC_PYTHON_EXECUTABLE", "python"),
    supertonicModel: optionalString("SUPERTONIC_MODEL", "supertonic-3").toLowerCase(),
    supertonicVoice: optionalString("SUPERTONIC_VOICE", "M1"),
    supertonicSteps: optionalInteger("SUPERTONIC_STEPS", 5),
    supertonicSpeed: optionalFloat("SUPERTONIC_SPEED", 1.05),
    supertonicLanguage: optionalString("SUPERTONIC_LANGUAGE", "en").toLowerCase(),
    supertonicCacheDir: optionalPath("SUPERTONIC_CACHE_DIR")
      ?? path.join(process.cwd(), ".cache", "supertonic3"),
    supertonicIntraOpThreads: optionalInteger("SUPERTONIC_INTRA_OP_THREADS"),
    supertonicInterOpThreads: optionalInteger("SUPERTONIC_INTER_OP_THREADS"),
    kokoroModel: optionalPath("KOKORO_MODEL") ?? "onnx-community/Kokoro-82M-v1.0-ONNX",
    kokoroVoice: optionalString("KOKORO_VOICE", "af_heart"),
    kokoroDtype: optionalString("KOKORO_DTYPE", "q8").toLowerCase(),
    kokoroSpeed: optionalFloat("KOKORO_SPEED", 1),
    kokoroCacheDir: optionalPath("KOKORO_CACHE_DIR") ?? path.join(process.cwd(), ".cache", "kokoro"),
    piperExecutable: optionalExecutable("PIPER_EXECUTABLE", "piper"),
    piperModel: optionalPath("PIPER_MODEL"),
    piperConfig: optionalPath("PIPER_CONFIG"),
    piperSpeaker: optionalInteger("PIPER_SPEAKER"),
    piperLengthScale: optionalFloat("PIPER_LENGTH_SCALE"),
    piperNoiseScale: optionalFloat("PIPER_NOISE_SCALE"),
    piperNoiseW: optionalFloat("PIPER_NOISE_W"),
    espeakExecutable: optionalString("ESPEAK_EXECUTABLE", "espeak-ng"),
    espeakVoice: optionalString("ESPEAK_VOICE", "en-us"),
    espeakSpeed: optionalInteger("ESPEAK_SPEED", 165),
    ffmpegExecutable: optionalString("FFMPEG_EXECUTABLE", "ffmpeg"),
    maxChars: optionalInteger("TTS_MAX_CHARS", 280),
    queueLimit: optionalInteger("TTS_QUEUE_LIMIT", 30),
    speakerAnnouncementCooldownMs:
      optionalInteger("TTS_SPEAKER_COOLDOWN_SECONDS", 60) * 1000,
    tempDir: optionalPath("TTS_TEMP_DIR") ?? "/tmp/discord-tts-bot",
  };

  if (settings.maxChars < 1) {
    throw new Error("TTS_MAX_CHARS must be at least 1");
  }
  if (settings.queueLimit < 1) {
    throw new Error("TTS_QUEUE_LIMIT must be at least 1");
  }
  if (
    !Number.isSafeInteger(settings.speakerAnnouncementCooldownMs)
    || settings.speakerAnnouncementCooldownMs < 0
  ) {
    throw new Error("TTS_SPEAKER_COOLDOWN_SECONDS must be a non-negative integer");
  }
  if (!SUPERTONIC_MODELS.has(settings.supertonicModel)) {
    throw new Error(
      `SUPERTONIC_MODEL must be one of: ${[...SUPERTONIC_MODELS].sort().join(", ")}`,
    );
  }
  if (settings.supertonicSteps < 1 || settings.supertonicSteps > 100) {
    throw new Error("SUPERTONIC_STEPS must be between 1 and 100");
  }
  if (settings.supertonicSpeed < 0.7 || settings.supertonicSpeed > 2) {
    throw new Error("SUPERTONIC_SPEED must be between 0.7 and 2.0");
  }
  if (settings.supertonicIntraOpThreads !== null && settings.supertonicIntraOpThreads < 1) {
    throw new Error("SUPERTONIC_INTRA_OP_THREADS must be at least 1");
  }
  if (settings.supertonicInterOpThreads !== null && settings.supertonicInterOpThreads < 1) {
    throw new Error("SUPERTONIC_INTER_OP_THREADS must be at least 1");
  }
  if (!KOKORO_DTYPES.has(settings.kokoroDtype)) {
    throw new Error(`KOKORO_DTYPE must be one of: ${[...KOKORO_DTYPES].sort().join(", ")}`);
  }
  if (settings.kokoroSpeed <= 0) {
    throw new Error("KOKORO_SPEED must be greater than 0");
  }
  if (settings.ttsEngine === "piper" && settings.piperModel === null) {
    throw new Error("PIPER_MODEL is required when TTS_ENGINE=piper");
  }

  return settings;
}

function requiredString(name) {
  const value = optionalString(name, null);
  if (value === null) {
    throw new Error(`${name} is required`);
  }
  return value;
}

function optionalString(name, fallback = null) {
  const value = process.env[name]?.trim();
  if (value === undefined || value === "") {
    return fallback;
  }
  return value;
}

function optionalInteger(name, fallback = null) {
  const value = optionalString(name, null);
  if (value === null) {
    return fallback;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed)) {
    throw new Error(`${name} must be an integer`);
  }
  return parsed;
}

function optionalFloat(name, fallback = null) {
  const value = optionalString(name, null);
  if (value === null) {
    return fallback;
  }
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${name} must be a number`);
  }
  return parsed;
}

function optionalBoolean(name, fallback = null) {
  const value = optionalString(name, null);
  if (value === null) {
    return fallback;
  }

  const normalized = value.toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  throw new Error(`${name} must be a boolean`);
}

function optionalPath(name) {
  const value = optionalString(name, null);
  if (value === null) {
    return null;
  }
  if (value === "~") {
    return os.homedir();
  }
  if (value.startsWith("~/")) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

function optionalExecutable(name, fallback) {
  const value = optionalString(name, fallback);
  if (path.isAbsolute(value) || value.includes(path.sep)) {
    return optionalPath(name) ?? value;
  }

  const projectLocalExecutable = path.join(process.cwd(), ".venv", "bin", value);
  if (existsSync(projectLocalExecutable)) {
    return projectLocalExecutable;
  }
  return value;
}
