import assert from "node:assert/strict";
import test from "node:test";

import { selectDirectMessageTarget } from "../src/bot.js";

function state(guildId, channelId, connected = true) {
  return {
    guildId,
    connection: {
      joinConfig: {
        channelId,
      },
    },
    isConnected: () => connected,
  };
}

function clientWithVoiceStates(guildVoiceStates) {
  return {
    guilds: {
      cache: new Map(
        Object.entries(guildVoiceStates).map(([guildId, voiceStates]) => [
          guildId,
          {
            voiceStates: {
              cache: new Map(
                Object.entries(voiceStates).map(([userId, channelId]) => [
                  userId,
                  { channelId },
                ]),
              ),
            },
          },
        ]),
      ),
    },
  };
}

test("selectDirectMessageTarget returns null when no speech state is active", () => {
  const states = new Map([
    ["guild-a", state("guild-a", "voice-a", false)],
  ]);

  assert.equal(selectDirectMessageTarget(clientWithVoiceStates({}), states, "user-a"), null);
});

test("selectDirectMessageTarget rejects a DM author outside the bot's voice channel", () => {
  const target = state("guild-a", "voice-a");
  const states = new Map([["guild-a", target]]);
  const client = clientWithVoiceStates({
    "guild-a": {
      "user-a": "elsewhere",
    },
  });

  assert.equal(selectDirectMessageTarget(client, states, "user-a"), null);
});

test("selectDirectMessageTarget uses the sole active voice channel containing the DM author", () => {
  const target = state("guild-a", "voice-a");
  const states = new Map([["guild-a", target]]);
  const client = clientWithVoiceStates({
    "guild-a": {
      "user-a": "voice-a",
    },
  });

  assert.equal(selectDirectMessageTarget(client, states, "user-a"), target);
});

test("selectDirectMessageTarget uses the active voice channel containing the DM author", () => {
  const guildA = state("guild-a", "voice-a");
  const guildB = state("guild-b", "voice-b");
  const states = new Map([
    ["guild-a", guildA],
    ["guild-b", guildB],
  ]);
  const client = clientWithVoiceStates({
    "guild-a": {
      "user-a": "elsewhere",
    },
    "guild-b": {
      "user-a": "voice-b",
    },
  });

  assert.equal(selectDirectMessageTarget(client, states, "user-a"), guildB);
});

test("selectDirectMessageTarget rejects ambiguous direct message targets", () => {
  const guildA = state("guild-a", "voice-a");
  const guildB = state("guild-b", "voice-b");
  const states = new Map([
    ["guild-a", guildA],
    ["guild-b", guildB],
  ]);
  const client = clientWithVoiceStates({
    "guild-a": {
      "user-a": "voice-a",
    },
    "guild-b": {
      "user-a": "voice-b",
    },
  });

  assert.equal(selectDirectMessageTarget(client, states, "user-a"), null);
});
