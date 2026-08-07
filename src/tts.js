import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

import {
  closeSupertonic,
  prepareSupertonic,
  synthesizeSupertonic,
} from "./supertonic.js";

export class TTSError extends Error {}

const synthesizeKokoro = createKokoroSynthesizer();

export async function synthesize(settings, text, outputPath) {
  if (settings.ttsEngine === "supertonic") {
    try {
      await synthesizeSupertonic(settings, text, outputPath);
      await assertOutputFile(outputPath, "Supertonic");
      return;
    } catch (error) {
      if (error instanceof TTSError) {
        throw error;
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new TTSError(`Supertonic failed: ${detail}`, { cause: error });
    }
  }
  if (settings.ttsEngine === "kokoro") {
    await synthesizeKokoro(settings, text, outputPath);
    return;
  }
  if (settings.ttsEngine === "piper") {
    await synthesizePiper(settings, text, outputPath);
    return;
  }
  if (settings.ttsEngine === "espeak") {
    await synthesizeEspeak(settings, text, outputPath);
    return;
  }
  throw new TTSError(`Unsupported TTS engine: ${settings.ttsEngine}`);
}

export async function prepareTts(settings) {
  if (settings.ttsEngine === "supertonic") {
    await prepareSupertonic(settings);
  }
}

export async function closeTts() {
  await closeSupertonic();
}

export function createKokoroSynthesizer(loadModel = loadKokoroModel) {
  const modelPromises = new Map();

  return async (settings, text, outputPath) => {
    const modelKey = JSON.stringify([
      settings.kokoroModel,
      settings.kokoroDtype,
      settings.kokoroCacheDir,
    ]);
    let modelPromise = modelPromises.get(modelKey);
    if (modelPromise === undefined) {
      modelPromise = Promise.resolve().then(() => loadModel(settings));
      modelPromises.set(modelKey, modelPromise);
      modelPromise.catch(() => {
        if (modelPromises.get(modelKey) === modelPromise) {
          modelPromises.delete(modelKey);
        }
      });
    }

    try {
      const tts = await modelPromise;
      const audio = await tts.generate(text, {
        voice: settings.kokoroVoice,
        speed: settings.kokoroSpeed,
      });
      await audio.save(outputPath);
      await assertOutputFile(outputPath, "Kokoro");
    } catch (error) {
      if (error instanceof TTSError) {
        throw error;
      }
      const detail = error instanceof Error ? error.message : String(error);
      throw new TTSError(`Kokoro failed: ${detail}`, { cause: error });
    }
  };
}

async function loadKokoroModel(settings) {
  const { env } = await import("@huggingface/transformers");
  env.cacheDir = settings.kokoroCacheDir;

  const { KokoroTTS } = await import("kokoro-js");
  console.log(
    `Loading Kokoro model ${settings.kokoroModel} on CPU (${settings.kokoroDtype})`,
  );
  const model = await KokoroTTS.from_pretrained(settings.kokoroModel, {
    device: "cpu",
    dtype: settings.kokoroDtype,
  });
  console.log(`Kokoro model ${settings.kokoroModel} is ready`);
  return model;
}

async function synthesizePiper(settings, text, outputPath) {
  const args = [
    "--model",
    settings.piperModel,
    "--output_file",
    outputPath,
  ];
  if (settings.piperConfig !== null) {
    args.push("--config", settings.piperConfig);
  }
  if (settings.piperSpeaker !== null) {
    args.push("--speaker", String(settings.piperSpeaker));
  }
  if (settings.piperLengthScale !== null) {
    args.push("--length_scale", String(settings.piperLengthScale));
  }
  if (settings.piperNoiseScale !== null) {
    args.push("--noise_scale", String(settings.piperNoiseScale));
  }
  if (settings.piperNoiseW !== null) {
    args.push("--noise_w", String(settings.piperNoiseW));
  }

  await runProcess(settings.piperExecutable, args, { input: text, label: "Piper" });
  await assertOutputFile(outputPath, "Piper");
}

async function synthesizeEspeak(settings, text, outputPath) {
  await runProcess(settings.espeakExecutable, [
    "-w",
    outputPath,
    "-v",
    settings.espeakVoice,
    "-s",
    String(settings.espeakSpeed),
    text,
  ], { label: "eSpeak" });
  await assertOutputFile(outputPath, "eSpeak");
}

function runProcess(executable, args, { input = null, label }) {
  return new Promise((resolve, reject) => {
    const childProcess = spawn(executable, args, {
      stdio: ["pipe", "ignore", "pipe"],
    });
    let stderr = "";

    childProcess.stderr.setEncoding("utf8");
    childProcess.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 8000) {
        stderr = stderr.slice(-8000);
      }
    });
    childProcess.once("error", (error) => {
      reject(new TTSError(`Could not start ${label}: ${error.message}`));
    });
    childProcess.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const status = code === null ? `signal ${signal}` : `exit code ${code}`;
      const detail = stderr.trim();
      reject(new TTSError(`${label} failed with ${status}${detail ? `: ${detail}` : ""}`));
    });

    if (input === null) {
      childProcess.stdin.end();
    } else {
      childProcess.stdin.end(input, "utf8");
    }
  });
}

async function assertOutputFile(outputPath, label) {
  const info = await stat(outputPath).catch(() => null);
  if (info === null || info.size === 0) {
    throw new TTSError(`${label} did not create an audio file`);
  }
}
