import { spawn } from "node:child_process";
import { stat } from "node:fs/promises";

export class TTSError extends Error {}

export async function synthesize(settings, text, outputPath) {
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
