import assert from "node:assert/strict";
import test from "node:test";

import { sanitizeMessageText, sanitizeSpeakerHandle } from "../src/sanitizer.js";

function clean(text) {
  return sanitizeMessageText(text, 280);
}

test("sanitizes links", () => {
  assert.equal(clean("look https://example.com/a?b=1 now"), "look now");
  assert.equal(clean("read [docs](https://example.com/docs)"), "read docs");
});

test("sanitizes Discord tags and custom emoji", () => {
  assert.equal(clean("hi <@123456789012345678> <#222222222222222222>"), "hi");
  assert.equal(clean("nice <:party:123456789012345678> ok"), "nice ok");
  assert.equal(clean("at <t:1713548400:F>"), "at");
});

test("sanitizes long number jumbles", () => {
  assert.equal(clean("ticket 1234567890123 is noisy"), "ticket is noisy");
  assert.equal(clean("room 204 is fine"), "room 204 is fine");
});

test("truncates on word boundary", () => {
  assert.equal(sanitizeMessageText("one two three", 8), "one two...");
});

test("speaker handle has fallback", () => {
  assert.equal(sanitizeSpeakerHandle("<@123456789012345678>"), "Someone");
  assert.equal(sanitizeSpeakerHandle("@Jane_Doe"), "JaneDoe");
});
