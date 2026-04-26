import { spawn } from "node:child_process";

import {
  AudioPlayerStatus,
  createAudioResource,
  StreamType,
} from "@discordjs/voice";

export function createFileResource(inputPath, settings, metadata = {}) {
  return createOggOpusResource(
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
      "pipe:1",
    ],
    settings,
    metadata,
  );
}

export function createProbeResource(settings) {
  return createOggOpusResource(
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
      "pipe:1",
    ],
    settings,
    { kind: "probe" },
  );
}

export async function playResource(player, resource) {
  const ffmpeg = resource.metadata.ffmpeg;
  const processDone = waitForProcess(ffmpeg, resource.metadata.getStderr, "ffmpeg");
  const playbackDone = waitForPlayback(player);

  try {
    player.play(resource);
    const results = await Promise.allSettled([playbackDone, processDone]);
    const failure = results.find((result) => result.status === "rejected");
    if (failure) {
      throw failure.reason;
    }
  } finally {
    if (ffmpeg.exitCode === null && !ffmpeg.killed) {
      ffmpeg.kill("SIGKILL");
    }
  }
}

function createOggOpusResource(args, settings, metadata) {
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

  return createAudioResource(ffmpeg.stdout, {
    inputType: StreamType.OggOpus,
    metadata: {
      ...metadata,
      ffmpeg,
      getStderr: () => stderr.trim(),
    },
  });
}

function waitForPlayback(player) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      player.off("stateChange", onStateChange);
      player.off("error", onError);
    };
    const onStateChange = (_oldState, newState) => {
      if (newState.status === AudioPlayerStatus.Idle) {
        cleanup();
        resolve();
      }
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };

    player.on("stateChange", onStateChange);
    player.once("error", onError);
  });
}

function waitForProcess(childProcess, getStderr, label) {
  return new Promise((resolve, reject) => {
    childProcess.once("error", (error) => {
      reject(new Error(`Could not start ${label}: ${error.message}`));
    });
    childProcess.once("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }

      const status = code === null ? `signal ${signal}` : `exit code ${code}`;
      const detail = getStderr();
      reject(new Error(`${label} failed with ${status}${detail ? `: ${detail}` : ""}`));
    });
  });
}
