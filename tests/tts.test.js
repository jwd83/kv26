import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createKokoroSynthesizer, TTSError } from "../src/tts.js";

function settings(overrides = {}) {
  return {
    kokoroModel: "test/kokoro",
    kokoroVoice: "af_heart",
    kokoroDtype: "q8",
    kokoroSpeed: 1,
    kokoroCacheDir: "/tmp/test-kokoro-cache",
    ...overrides,
  };
}

test("Kokoro synthesizer loads each model once and saves generated audio", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "kokoro-tts-test-"));
  const calls = [];
  const synthesize = createKokoroSynthesizer(async (modelSettings) => {
    calls.push({ type: "load", settings: modelSettings });
    return {
      async generate(text, options) {
        calls.push({ type: "generate", text, options });
        return {
          async save(outputPath) {
            await writeFile(outputPath, "test wav data");
          },
        };
      },
    };
  });

  try {
    const firstPath = path.join(tempDir, "first.wav");
    const secondPath = path.join(tempDir, "second.wav");
    const modelSettings = settings({ kokoroSpeed: 1.15 });

    await synthesize(modelSettings, "First message", firstPath);
    await synthesize(modelSettings, "Second message", secondPath);

    assert.equal(calls.filter((call) => call.type === "load").length, 1);
    assert.deepEqual(calls[1], {
      type: "generate",
      text: "First message",
      options: { voice: "af_heart", speed: 1.15 },
    });
    assert.equal(await readFile(firstPath, "utf8"), "test wav data");
    assert.equal(await readFile(secondPath, "utf8"), "test wav data");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("Kokoro synthesizer retries a model load after failure", async () => {
  let attempts = 0;
  const synthesize = createKokoroSynthesizer(async () => {
    attempts++;
    throw new Error("model unavailable");
  });

  await assert.rejects(
    synthesize(settings(), "Message", "/tmp/unused.wav"),
    (error) => error instanceof TTSError && error.message === "Kokoro failed: model unavailable",
  );
  await assert.rejects(synthesize(settings(), "Message", "/tmp/unused.wav"), TTSError);
  assert.equal(attempts, 2);
});
