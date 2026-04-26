import os from "node:os";
import { existsSync } from "node:fs";
import path from "node:path";

import dotenv from "dotenv";

const SUPPORTED_TTS_ENGINES = new Set(["piper", "espeak"]);

export function loadSettings() {
  dotenv.config({ quiet: true });

  const ttsEngine = optionalString("TTS_ENGINE", "piper").toLowerCase();
  if (!SUPPORTED_TTS_ENGINES.has(ttsEngine)) {
    throw new Error(`TTS_ENGINE must be one of: ${[...SUPPORTED_TTS_ENGINES].sort().join(", ")}`);
  }

  const settings = {
    discordToken: requiredString("DISCORD_TOKEN"),
    commandGuildId: optionalString("DISCORD_GUILD_ID", null),
    discordDaveEncryption: optionalBoolean("DISCORD_DAVE_ENCRYPTION", false),
    ttsEngine,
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
    tempDir: optionalPath("TTS_TEMP_DIR") ?? "/tmp/discord-tts-bot",
  };

  if (settings.maxChars < 1) {
    throw new Error("TTS_MAX_CHARS must be at least 1");
  }
  if (settings.queueLimit < 1) {
    throw new Error("TTS_QUEUE_LIMIT must be at least 1");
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
