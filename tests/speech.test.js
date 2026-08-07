import assert from "node:assert/strict";
import test from "node:test";

import { OrderedSpeechQueue, SpeakerAnnouncementTracker } from "../src/speech.js";

function deferred() {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function waitFor(predicate) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("Condition was not met");
}

test("speaker announcements repeat only after a speaker change or room inactivity", () => {
  const tracker = new SpeakerAnnouncementTracker(60_000);

  assert.equal(tracker.format({
    announcement: "Alice says",
    receivedAt: 0,
    roomId: "general",
    speakerId: "alice",
    text: "one",
  }), "Alice says one");
  assert.equal(tracker.format({
    announcement: "Alice says",
    receivedAt: 30_000,
    roomId: "general",
    speakerId: "alice",
    text: "two",
  }), "two");
  assert.equal(tracker.format({
    announcement: "Bob says",
    receivedAt: 40_000,
    roomId: "general",
    speakerId: "bob",
    text: "three",
  }), "Bob says three");
  assert.equal(tracker.format({
    announcement: "Bob says",
    receivedAt: 99_999,
    roomId: "general",
    speakerId: "bob",
    text: "four",
  }), "four");
  assert.equal(tracker.format({
    announcement: "Bob says",
    receivedAt: 159_999,
    roomId: "general",
    speakerId: "bob",
    text: "five",
  }), "Bob says five");
});

test("changing rooms starts a new announced speaker turn", () => {
  const tracker = new SpeakerAnnouncementTracker(60_000);
  const message = {
    announcement: "Alice says",
    receivedAt: 0,
    speakerId: "alice",
    text: "hello",
  };

  assert.equal(tracker.format({ ...message, roomId: "general" }), "Alice says hello");
  assert.equal(tracker.format({ ...message, receivedAt: 1, roomId: "general" }), "hello");
  assert.equal(tracker.format({ ...message, receivedAt: 2, roomId: "games" }), "Alice says hello");
  assert.equal(tracker.format({ ...message, receivedAt: 3, roomId: "general" }), "Alice says hello");
});

test("ordered speech queue prepares ahead during playback without reordering", async () => {
  const firstPlaybackStarted = deferred();
  const finishFirstPlayback = deferred();
  const prepared = [];
  const played = [];
  const disposed = [];
  const errors = [];
  const queue = new OrderedSpeechQueue({
    maxQueued: 10,
    async prepare(item) {
      prepared.push(item);
      return `audio:${item}`;
    },
    async play(audio, item) {
      played.push({ audio, item });
      if (item === "first") {
        firstPlaybackStarted.resolve();
        await finishFirstPlayback.promise;
      }
    },
    async dispose(audio) {
      disposed.push(audio);
    },
    onError(error) {
      errors.push(error);
    },
  });

  assert.equal(queue.enqueue("first"), true);
  assert.equal(queue.enqueue("second"), true);
  assert.equal(queue.enqueue("third"), true);

  await firstPlaybackStarted.promise;
  await waitFor(() => prepared.length === 3);
  assert.deepEqual(prepared, ["first", "second", "third"]);
  assert.deepEqual(played, [{ audio: "audio:first", item: "first" }]);

  finishFirstPlayback.resolve();
  await queue.onIdle();

  assert.deepEqual(played, [
    { audio: "audio:first", item: "first" },
    { audio: "audio:second", item: "second" },
    { audio: "audio:third", item: "third" },
  ]);
  assert.deepEqual(disposed, ["audio:first", "audio:second", "audio:third"]);
  assert.deepEqual(errors, []);
});
