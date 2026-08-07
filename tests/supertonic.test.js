import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";

import {
  createSupertonicBackend,
  SupertonicWorkerError,
} from "../src/supertonic.js";

function settings(overrides = {}) {
  return {
    supertonicPythonExecutable: "/test/python",
    supertonicModel: "supertonic-3",
    supertonicVoice: "M1",
    supertonicSteps: 5,
    supertonicSpeed: 1.05,
    supertonicLanguage: "en",
    supertonicCacheDir: "/test/cache",
    supertonicIntraOpThreads: null,
    supertonicInterOpThreads: null,
    ...overrides,
  };
}

function createFakeSpawner({ requestError = null } = {}) {
  const calls = [];
  const requests = [];

  function spawnProcess(executable, args, options) {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    calls.push({ args, executable, options });

    let input = "";
    let closed = false;
    function close(code, signal = null) {
      if (closed) {
        return;
      }
      closed = true;
      queueMicrotask(() => child.emit("close", code, signal));
    }

    child.kill = () => {
      close(null, "SIGTERM");
      return true;
    };
    child.stdin.setEncoding("utf8");
    child.stdin.on("data", (chunk) => {
      input += chunk;
      let newlineIndex = input.indexOf("\n");
      while (newlineIndex !== -1) {
        const line = input.slice(0, newlineIndex);
        input = input.slice(newlineIndex + 1);
        const request = JSON.parse(line);
        requests.push(request);
        queueMicrotask(async () => {
          if (requestError !== null) {
            child.stdout.write(`${JSON.stringify({
              id: request.id,
              ok: false,
              error: requestError,
            })}\n`);
            return;
          }
          await writeFile(request.outputPath, "test wav data");
          child.stdout.write(`${JSON.stringify({ id: request.id, ok: true })}\n`);
        });
        newlineIndex = input.indexOf("\n");
      }
    });
    child.stdin.once("finish", () => close(0));
    queueMicrotask(() => child.stdout.write('{"type":"ready"}\n'));
    return child;
  }

  return { calls, requests, spawnProcess };
}

test("Supertonic backend keeps one worker loaded across requests", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "supertonic-test-"));
  const fake = createFakeSpawner();
  const backend = createSupertonicBackend({
    spawnProcess: fake.spawnProcess,
    workerPath: "/test/worker.py",
    log: () => {},
  });

  try {
    const firstPath = path.join(tempDir, "first.wav");
    const secondPath = path.join(tempDir, "second.wav");
    await backend.prepare(settings());
    await backend.synthesize(settings(), "First message", firstPath);
    await backend.synthesize(settings(), "Second message", secondPath);

    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].executable, "/test/python");
    assert.deepEqual(fake.calls[0].options.stdio, ["pipe", "pipe", "pipe"]);
    assert.equal("SUPERTONIC_INTRA_OP_THREADS" in fake.calls[0].options.env, false);
    assert.equal("SUPERTONIC_INTER_OP_THREADS" in fake.calls[0].options.env, false);
    assert.deepEqual(fake.calls[0].args, [
      "/test/worker.py",
      "--model", "supertonic-3",
      "--voice", "M1",
      "--steps", "5",
      "--speed", "1.05",
      "--language", "en",
      "--cache-dir", "/test/cache",
    ]);
    assert.deepEqual(fake.requests.map(({ text }) => text), ["First message", "Second message"]);
    assert.equal(await readFile(firstPath, "utf8"), "test wav data");
    assert.equal(await readFile(secondPath, "utf8"), "test wav data");
  } finally {
    await backend.close();
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("Supertonic backend reports synthesis errors from the worker", async () => {
  const fake = createFakeSpawner({ requestError: "unknown voice" });
  const backend = createSupertonicBackend({
    spawnProcess: fake.spawnProcess,
    workerPath: "/test/worker.py",
    log: () => {},
  });

  try {
    await assert.rejects(
      backend.synthesize(settings(), "Message", "/tmp/unused.wav"),
      (error) => error instanceof SupertonicWorkerError
        && error.message === "Supertonic synthesis failed: unknown voice",
    );
  } finally {
    await backend.close();
  }
});
