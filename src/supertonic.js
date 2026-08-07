import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DEFAULT_STARTUP_TIMEOUT_MS = 10 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
const WORKER_PATH = fileURLToPath(new URL("./supertonic_worker.py", import.meta.url));

export class SupertonicWorkerError extends Error {}

export function createSupertonicBackend({
  spawnProcess = spawn,
  workerPath = WORKER_PATH,
  startupTimeoutMs = DEFAULT_STARTUP_TIMEOUT_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  log = (message) => console.error(message),
} = {}) {
  let activeWorker = null;

  async function getWorker(settings) {
    const workerKey = JSON.stringify(buildWorkerArgs(settings, workerPath));
    if (activeWorker !== null && activeWorker.key !== workerKey) {
      await activeWorker.close();
      activeWorker = null;
    }
    if (activeWorker === null || activeWorker.closed) {
      activeWorker = startWorker(settings, {
        key: workerKey,
        log,
        requestTimeoutMs,
        spawnProcess,
        startupTimeoutMs,
        workerPath,
      });
    }

    const worker = activeWorker;
    try {
      await worker.ready;
      return worker;
    } catch (error) {
      if (activeWorker === worker && worker.closed) {
        activeWorker = null;
      }
      throw error;
    }
  }

  async function prepare(settings) {
    await getWorker(settings);
  }

  async function synthesize(settings, text, outputPath) {
    const worker = await getWorker(settings);
    await worker.request(text, outputPath);
  }

  async function close() {
    const worker = activeWorker;
    activeWorker = null;
    await worker?.close();
  }

  return { close, prepare, synthesize };
}

const defaultBackend = createSupertonicBackend();

export const synthesizeSupertonic = defaultBackend.synthesize;
export const prepareSupertonic = defaultBackend.prepare;
export const closeSupertonic = defaultBackend.close;

function startWorker(settings, {
  key,
  log,
  requestTimeoutMs,
  spawnProcess,
  startupTimeoutMs,
  workerPath,
}) {
  const args = buildWorkerArgs(settings, workerPath);
  const workerEnvironment = { ...process.env };
  delete workerEnvironment.SUPERTONIC_INTRA_OP_THREADS;
  delete workerEnvironment.SUPERTONIC_INTER_OP_THREADS;
  const child = spawnProcess(settings.supertonicPythonExecutable, args, {
    env: workerEnvironment,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map();
  let closed = false;
  let nextRequestId = 1;
  let stderrTail = "";
  let stdoutBuffer = "";
  let resolveReady;
  let rejectReady;
  let resolveClosed;

  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const closedPromise = new Promise((resolve) => {
    resolveClosed = resolve;
  });
  const startupTimer = setTimeout(() => {
    fail(new SupertonicWorkerError("Supertonic worker timed out during startup"));
    child.kill();
  }, startupTimeoutMs);
  startupTimer.unref?.();

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    stdoutBuffer += chunk;
    let newlineIndex = stdoutBuffer.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = stdoutBuffer.slice(0, newlineIndex).trim();
      stdoutBuffer = stdoutBuffer.slice(newlineIndex + 1);
      if (line) {
        handleMessage(line);
      }
      newlineIndex = stdoutBuffer.indexOf("\n");
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => {
    stderrTail = `${stderrTail}${chunk}`.slice(-8000);
    for (const line of chunk.trim().split(/\r?\n/u)) {
      if (line) {
        log(`[Supertonic] ${line}`);
      }
    }
  });

  child.stdin.on("error", (error) => {
    if (!closed) {
      fail(new SupertonicWorkerError(`Supertonic worker input failed: ${error.message}`));
    }
  });
  child.once("error", (error) => {
    fail(new SupertonicWorkerError(`Could not start Supertonic worker: ${error.message}`));
  });
  child.once("close", (code, signal) => {
    const status = code === null ? `signal ${signal}` : `exit code ${code}`;
    const detail = stderrTail.trim();
    fail(new SupertonicWorkerError(
      `Supertonic worker stopped with ${status}${detail ? `: ${detail}` : ""}`,
    ));
    resolveClosed();
  });

  function handleMessage(line) {
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      fail(new SupertonicWorkerError(`Supertonic worker returned invalid JSON: ${error.message}`));
      child.kill();
      return;
    }

    if (message.type === "ready") {
      clearTimeout(startupTimer);
      resolveReady();
      return;
    }

    const request = pending.get(message.id);
    if (request === undefined) {
      return;
    }
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.ok === true) {
      request.resolve();
    } else {
      request.reject(new SupertonicWorkerError(
        `Supertonic synthesis failed: ${message.error ?? "unknown worker error"}`,
      ));
    }
  }

  function fail(error) {
    if (closed) {
      return;
    }
    closed = true;
    clearTimeout(startupTimer);
    rejectReady(error);
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    pending.clear();
  }

  function request(text, outputPath) {
    if (closed) {
      return Promise.reject(new SupertonicWorkerError("Supertonic worker is not running"));
    }

    const id = String(nextRequestId++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new SupertonicWorkerError("Supertonic synthesis timed out"));
      }, requestTimeoutMs);
      timer.unref?.();
      pending.set(id, { reject, resolve, timer });
      child.stdin.write(`${JSON.stringify({ id, text, outputPath })}\n`, "utf8");
    });
  }

  async function close() {
    if (!closed) {
      fail(new SupertonicWorkerError("Supertonic worker stopped"));
      child.stdin.end();
      const killTimer = setTimeout(() => child.kill(), 5000);
      killTimer.unref?.();
      await closedPromise;
      clearTimeout(killTimer);
    }
  }

  return {
    close,
    get closed() {
      return closed;
    },
    key,
    ready,
    request,
  };
}

function buildWorkerArgs(settings, workerPath) {
  const args = [
    workerPath,
    "--model",
    settings.supertonicModel,
    "--voice",
    settings.supertonicVoice,
    "--steps",
    String(settings.supertonicSteps),
    "--speed",
    String(settings.supertonicSpeed),
    "--language",
    settings.supertonicLanguage,
    "--cache-dir",
    settings.supertonicCacheDir,
  ];
  if (settings.supertonicIntraOpThreads !== null) {
    args.push("--intra-op-threads", String(settings.supertonicIntraOpThreads));
  }
  if (settings.supertonicInterOpThreads !== null) {
    args.push("--inter-op-threads", String(settings.supertonicInterOpThreads));
  }
  return args;
}
