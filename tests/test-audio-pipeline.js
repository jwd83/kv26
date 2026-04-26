import assert from "node:assert/strict";
import { mkdtemp, stat, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";

import { convertToOggOpus, generateProbeTone } from "../src/audio.js";

const settings = {
  ffmpegExecutable: process.env.FFMPEG_EXECUTABLE || "ffmpeg",
};

async function makeTempDir() {
  return mkdtemp(path.join(os.tmpdir(), "tts-test-"));
}

test("generateProbeTone creates a non-empty Ogg Opus file", async () => {
  const tmpDir = await makeTempDir();
  const probePath = path.join(tmpDir, "probe.ogg");
  try {
    await generateProbeTone(probePath, settings);
    const info = await stat(probePath);
    assert.ok(info.size > 0, "Probe tone file should not be empty");
  } finally {
    await unlink(probePath).catch(() => {});
  }
});

test("convertToOggOpus creates a non-empty Ogg Opus file from mono WAV", async () => {
  const tmpDir = await makeTempDir();
  const wavPath = path.join(tmpDir, "input.wav");
  const oggPath = path.join(tmpDir, "output.ogg");

  // Generate a short mono WAV with ffmpeg to simulate TTS output
  await new Promise((resolve, reject) => {
    const ffmpeg = spawn(settings.ffmpegExecutable, [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=22050:cl=mono",
      "-t",
      "1",
      "-ac",
      "1",
      "-ar",
      "22050",
      wavPath,
    ]);
    let stderr = "";
    ffmpeg.stderr.setEncoding("utf8");
    ffmpeg.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    ffmpeg.once("error", reject);
    ffmpeg.once("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`ffmpeg failed: ${stderr.trim()}`));
      }
    });
  });

  try {
    await convertToOggOpus(wavPath, oggPath, settings);
    const info = await stat(oggPath);
    assert.ok(info.size > 0, "Converted Ogg Opus file should not be empty");
  } finally {
    await unlink(wavPath).catch(() => {});
    await unlink(oggPath).catch(() => {});
  }
});
