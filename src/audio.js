import { spawn } from "node:child_process";
import {
  AudioPlayerStatus,
  createAudioResource,
  StreamType,
} from "@discordjs/voice";

export async function convertToOggOpus(inputPath, outputPath, settings) {
  await runFfmpeg(
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-vn",
      "-ac",
      "2",
      "-ar",
      "48000",
      "-c:a",
      "libopus",
      "-b:a",
      "96k",
      "-f",
      "ogg",
      outputPath,
    ],
    settings,
  );
}

export async function generateProbeTone(outputPath, settings) {
  await runFfmpeg(
    [
      "-nostdin",
      "-hide_banner",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=880:duration=4",
      "-filter:a",
      "volume=0.35",
      "-vn",
      "-ac",
      "2",
      "-ar",
      "48000",
      "-c:a",
      "libopus",
      "-b:a",
      "96k",
      "-f",
      "ogg",
      outputPath,
    ],
    settings,
  );
}

export function createOggOpusResource(filePath, metadata = {}) {
  return createAudioResource(filePath, {
    inputType: StreamType.OggOpus,
    metadata,
  });
}

export async function playResource(player, resource, timeoutMs = 300_000) {
  const playbackDone = waitForPlayback(player, timeoutMs);
  player.play(resource);
  await playbackDone;
}

function runFfmpeg(args, settings) {
  return new Promise((resolve, reject) => {
    const ffmpeg = spawn(settings.ffmpegExecutable, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    ffmpeg.stderr.setEncoding("utf8");
    ffmpeg.stderr.on("data", (chunk) => {
      stderr += chunk;
      if (stderr.length > 8000) {
        stderr = stderr.slice(-8000);
      }
    });

    ffmpeg.once("error", (error) => {
      reject(new Error(`Could not start ffmpeg: ${error.message}`));
    });

    ffmpeg.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const status = code === null ? `signal ${signal}` : `exit code ${code}`;
      const detail = stderr.trim();
      reject(
        new Error(
          `ffmpeg failed with ${status}${detail ? `: ${detail}` : ""}`,
        ),
      );
    });
  });
}

function waitForPlayback(player, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`Playback timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      player.off("stateChange", onStateChange);
      player.off("error", onError);
    }

    function onStateChange(_oldState, newState) {
      if (newState.status === AudioPlayerStatus.Idle) {
        cleanup();
        resolve();
      }
    }

    function onError(error) {
      cleanup();
      reject(error);
    }

    player.on("stateChange", onStateChange);
    player.once("error", onError);
  });
}
