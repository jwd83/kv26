import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";

import {
  ChannelType,
  Client,
  Events,
  GatewayIntentBits,
  MessageFlags,
  Partials,
  PermissionFlagsBits,
  SlashCommandBuilder,
} from "discord.js";
import {
  AudioPlayerStatus,
  createAudioPlayer,
  entersState,
  generateDependencyReport,
  getVoiceConnection,
  joinVoiceChannel,
  NoSubscriberBehavior,
  VoiceConnectionStatus,
} from "@discordjs/voice";

import {
  convertToOggOpus,
  createOggOpusResource,
  generateProbeTone,
  playResource,
} from "./audio.js";
import { sanitizeMessageText, sanitizeSpeakerHandle } from "./sanitizer.js";
import { OrderedSpeechQueue, SpeakerAnnouncementTracker } from "./speech.js";
import { closeTts, prepareTts, synthesize } from "./tts.js";

export function createBot(settings) {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.GuildVoiceStates,
      GatewayIntentBits.DirectMessages,
      GatewayIntentBits.MessageContent,
    ],
    partials: [Partials.Channel],
  });
  const states = new Map();
  const commands = buildCommands();

  async function closeState(guildId, { disconnect = true } = {}) {
    const state = states.get(guildId);
    if (state === undefined) {
      return;
    }
    states.delete(guildId);
    await state.close({ disconnect });
  }

  client.once(Events.ClientReady, async (readyClient) => {
    await registerCommands(readyClient, settings, commands);
    console.log(`Logged in as ${readyClient.user.tag}`);
    console.log(generateDependencyReport());
  });

  client.on(Events.MessageCreate, async (message) => {
    if (message.author.bot) {
      return;
    }

    const receivedAt = Date.now();
    if (message.guildId === null) {
      await handleDirectMessage(message, settings, states, receivedAt);
      return;
    }

    await handleGuildMessage(message, settings, states, receivedAt);
  });

  client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
    if (client.user === null || newState.member?.id !== client.user.id) {
      return;
    }
    console.log(
      `Bot voice state in guild ${newState.guild.id}: ${oldState.channelId ?? "none"} -> ${newState.channelId ?? "none"}`,
    );
    if (oldState.channelId !== null && newState.channelId === null) {
      await closeState(newState.guild.id, { disconnect: false });
    }
  });

  client.on(Events.InteractionCreate, async (interaction) => {
    if (!interaction.isChatInputCommand()) {
      return;
    }

    try {
      if (interaction.commandName === "summon") {
        await handleSummon(interaction, settings, states, closeState);
        return;
      }
      if (interaction.commandName === "dismiss") {
        await handleDismiss(interaction, states, closeState);
        return;
      }
      if (interaction.commandName === "tts_status") {
        await handleStatus(interaction, states);
        return;
      }
      if (interaction.commandName === "tts_probe") {
        await handleProbe(interaction, states);
        return;
      }
      if (interaction.commandName === "tts_debug") {
        await handleDebug(interaction, settings, states);
      }
    } catch (error) {
      console.error(`Command /${interaction.commandName} failed:`, error);
      await replyToFailedInteraction(interaction);
    }
  });

  async function start() {
    await prepareTts(settings);
    await client.login(settings.discordToken);
  }

  async function stop() {
    await Promise.allSettled([...states.keys()].map((guildId) => closeState(guildId)));
    await closeTts();
    client.destroy();
  }

  return { client, start, stop };
}

class GuildSpeechState {
  constructor({ guildId, connection, settings }) {
    this.guildId = guildId;
    this.connection = connection;
    this.settings = settings;
    this.closed = false;
    this.player = createAudioPlayer({
      behaviors: {
        noSubscriber: NoSubscriberBehavior.Pause,
      },
    });
    this.connection.subscribe(this.player);
    this.speakerAnnouncements = new SpeakerAnnouncementTracker(
      this.settings.speakerAnnouncementCooldownMs,
    );
    this.speechQueue = new OrderedSpeechQueue({
      maxQueued: this.settings.queueLimit,
      prepare: (item) => this.prepareSpeech(item),
      play: (prepared) => this.playPreparedSpeech(prepared),
      dispose: (prepared) => this.disposePreparedSpeech(prepared),
      onError: (error, item, stage) => {
        const messageId = item?.messageId ?? "unknown";
        console.error(`Failed to ${stage} TTS message ${messageId}:`, error);
      },
    });

    this.connection.on(VoiceConnectionStatus.Disconnected, () => {
      console.warn(`Voice connection disconnected in guild ${this.guildId}`);
    });
    this.connection.on(VoiceConnectionStatus.Destroyed, () => {
      this.closed = true;
    });
    this.player.on("error", (error) => {
      console.error(`Discord audio player error in guild ${this.guildId}:`, error);
    });
    this.player.on("stateChange", (oldState, newState) => {
      console.log(
        `Player state in guild ${this.guildId}: ${oldState.status} -> ${newState.status}`,
      );
    });
  }

  isConnected() {
    return !this.closed && this.connection.state.status !== VoiceConnectionStatus.Destroyed;
  }

  queueSize() {
    return this.speechQueue.size();
  }

  playerStatus() {
    return this.player.state.status;
  }

  connectionStatus() {
    return this.connection.state.status;
  }

  enqueue(item) {
    if (this.closed) {
      return false;
    }
    if (!this.speechQueue.canEnqueue()) {
      console.warn(
        `Dropping TTS message ${item.messageId} in guild ${this.guildId} because the queue is full`,
      );
      return false;
    }

    const text = this.speakerAnnouncements.format({
      announcement: item.announcement,
      receivedAt: item.receivedAt,
      roomId: item.roomId,
      speakerId: item.speakerId,
      text: item.text,
    });
    return this.speechQueue.enqueue({ ...item, text });
  }

  async playProbe() {
    await this.playExclusive(async () => {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
      await waitForVoiceEncryption(this.connection, 10_000);
      await mkdir(this.settings.tempDir, { recursive: true });
      const probePath = path.join(
        this.settings.tempDir,
        `probe-${randomUUID()}.ogg`,
      );
      try {
        await generateProbeTone(probePath, this.settings);
        const resource = createOggOpusResource(probePath, { kind: "probe" });
        await playResource(this.player, resource);
      } finally {
        await unlink(probePath).catch((error) => {
          if (error.code !== "ENOENT") {
            console.warn(
              `Could not remove temporary probe file ${probePath}:`,
              error,
            );
          }
        });
      }
    });
  }

  async close({ disconnect = true } = {}) {
    this.closed = true;
    this.player.stop(true);
    if (disconnect && this.connection.state.status !== VoiceConnectionStatus.Destroyed) {
      this.connection.destroy();
    }
    await this.speechQueue.close();
  }

  async prepareSpeech(item) {
    await mkdir(this.settings.tempDir, { recursive: true });
    const wavPath = path.join(
      this.settings.tempDir,
      `${this.guildId}-${randomUUID()}.wav`,
    );
    const oggPath = path.join(
      this.settings.tempDir,
      `${this.guildId}-${randomUUID()}.ogg`,
    );
    let keepOgg = false;

    try {
      await synthesize(this.settings, item.text, wavPath);
      if (this.closed) {
        return { ...item, oggPath: null };
      }

      await convertToOggOpus(wavPath, oggPath, this.settings);
      keepOgg = true;
      return { ...item, oggPath };
    } finally {
      await removeTemporaryFile(wavPath);
      if (!keepOgg) {
        await removeTemporaryFile(oggPath);
      }
    }
  }

  async playPreparedSpeech(prepared) {
    if (this.closed || prepared.oggPath === null) {
      return;
    }

    await this.playExclusive(async () => {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
      if (this.closed) {
        return;
      }

      console.log(`Playing TTS message ${prepared.messageId} from ${prepared.oggPath}`);
      await waitForVoiceEncryption(this.connection, 10_000);
      const resource = createOggOpusResource(prepared.oggPath, {
        kind: "tts",
        messageId: prepared.messageId,
        channelName: prepared.channelName,
      });
      await playResource(this.player, resource);
    });
  }

  async disposePreparedSpeech(prepared) {
    if (prepared.oggPath !== null) {
      await removeTemporaryFile(prepared.oggPath);
    }
  }

  async playExclusive(callback) {
    const allowed = new Set([
      AudioPlayerStatus.Idle,
      AudioPlayerStatus.AutoPaused,
    ]);
    if (this.player.state.status === AudioPlayerStatus.Paused) {
      console.warn(
        `Player was Paused in guild ${this.guildId}; forcing stop before next playback`,
      );
      this.player.stop(true);
    }

    let attempts = 0;
    while (!allowed.has(this.player.state.status)) {
      if (attempts >= 300) {
        throw new Error(
          `Timed out waiting for player to become idle in guild ${this.guildId}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      attempts++;
    }
    await callback();
  }
}

async function removeTemporaryFile(filePath) {
  await unlink(filePath).catch((error) => {
    if (error.code !== "ENOENT") {
      console.warn(`Could not remove temporary audio file ${filePath}:`, error);
    }
  });
}

function buildCommands() {
  return [
    new SlashCommandBuilder()
      .setName("summon")
      .setDescription("Join your current voice channel and start speaking server messages."),
    new SlashCommandBuilder()
      .setName("dismiss")
      .setDescription("Stop TTS and leave the voice channel."),
    new SlashCommandBuilder()
      .setName("tts_status")
      .setDescription("Show whether TTS is active in this server."),
    new SlashCommandBuilder()
      .setName("tts_probe")
      .setDescription("Play a short diagnostic tone through the active Discord voice connection."),
    new SlashCommandBuilder()
      .setName("tts_debug")
      .setDescription("Show voice channel diagnostics for troubleshooting TTS audio."),
  ].map((command) => command.toJSON());
}

async function registerCommands(client, settings, commands) {
  if (settings.commandGuildId) {
    const guild = await client.guilds.fetch(settings.commandGuildId);
    await guild.commands.set(commands);
    console.log(`Synced slash commands to guild ${settings.commandGuildId}`);
    return;
  }

  await client.application.commands.set(commands);
  console.log("Synced global slash commands");
}

async function handleGuildMessage(message, settings, states, receivedAt) {
  const state = states.get(message.guildId);
  if (state === undefined || !state.isConnected()) {
    return;
  }

  await enqueueMessageForSpeech({
    state,
    message,
    settings,
    receivedAt,
    speakerHandle: message.member?.displayName || message.author.displayName || message.author.username,
    channelName: "name" in message.channel ? message.channel.name : "unknown",
    formatAnnouncement: (speaker) => `${speaker} says`,
  });
}

async function handleDirectMessage(message, settings, states, receivedAt) {
  const state = selectDirectMessageTarget(message.client, states, message.author.id);
  if (state === null) {
    console.warn(
      `Ignoring DM ${message.id} from ${message.author.id}; no unambiguous active voice connection`,
    );
    return;
  }

  await enqueueMessageForSpeech({
    state,
    message,
    settings,
    receivedAt,
    speakerHandle: message.author.displayName || message.author.username,
    channelName: "direct message",
    formatAnnouncement: (speaker) => `Direct message from ${speaker} says`,
  });
}

async function enqueueMessageForSpeech({
  state,
  message,
  settings,
  receivedAt,
  speakerHandle,
  channelName,
  formatAnnouncement,
}) {
  const cleanText = sanitizeMessageText(message.cleanContent || message.content, settings.maxChars);
  if (!cleanText) {
    return;
  }

  const speaker = sanitizeSpeakerHandle(speakerHandle);
  await state.enqueue({
    announcement: formatAnnouncement(speaker),
    text: cleanText,
    messageId: message.id,
    channelName,
    receivedAt,
    roomId: message.channelId,
    speakerId: message.author.id,
  });
}

export function selectDirectMessageTarget(client, states, authorId) {
  const activeStates = [...states.values()].filter((state) => state.isConnected());
  if (activeStates.length <= 1) {
    return activeStates[0] ?? null;
  }

  const matchingStates = activeStates.filter((state) =>
    authorIsInConnectedVoiceChannel(client, state, authorId),
  );
  if (matchingStates.length === 1) {
    return matchingStates[0];
  }

  return null;
}

function authorIsInConnectedVoiceChannel(client, state, authorId) {
  const guild = client.guilds.cache.get(state.guildId);
  const authorVoiceState = guild?.voiceStates.cache.get(authorId);
  return authorVoiceState?.channelId === state.connection.joinConfig.channelId;
}

async function replyToFailedInteraction(interaction) {
  const response = {
    content: "Command failed; check the service logs.",
    flags: MessageFlags.Ephemeral,
  };
  try {
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(response.content);
      return;
    }
    await interaction.reply(response);
  } catch (error) {
    console.error("Could not send command failure response:", error);
  }
}

function attachVoiceConnectionDiagnostics(connection, guildId) {
  const seenNetworking = new WeakSet();
  const attachFromState = (state) => {
    attachNetworkingDiagnostics(Reflect.get(state, "networking"), guildId, seenNetworking);
  };
  attachFromState(connection.state);

  connection.on("stateChange", (oldState, newState) => {
    attachFromState(newState);
    console.log(
      `Voice [${guildId}]: ${describeVoiceStateChange(oldState, newState)}`,
    );
  });
  connection.on("debug", (message) => {
    console.log(`Voice debug [${guildId}]: ${sanitizeVoiceDebugMessage(message)}`);
  });
  connection.on("error", (error) => {
    console.error(`Voice error [${guildId}]:`, error);
  });
}

function attachNetworkingDiagnostics(networking, guildId, seenNetworking) {
  if (networking === undefined || seenNetworking.has(networking)) {
    return;
  }
  seenNetworking.add(networking);

  networking.on("stateChange", (oldState, newState) => {
    console.log(
      `Voice network [${guildId}]: ${describeNetworkingState(oldState)} -> ${describeNetworkingState(newState)}`,
    );
  });
  networking.on("close", (code) => {
    console.warn(`Voice network close [${guildId}]: ${formatWebSocketCloseCode(code)}`);
  });
  networking.on("error", (error) => {
    console.error(`Voice network error [${guildId}]:`, error);
  });
}

function describeVoiceStateChange(oldState, newState) {
  const details = [`${oldState.status} -> ${newState.status}`];
  const oldNetworking = describeNetworkingState(Reflect.get(oldState, "networking")?.state);
  const newNetworking = describeNetworkingState(Reflect.get(newState, "networking")?.state);
  if (oldNetworking !== newNetworking) {
    details.push(`networking ${oldNetworking} -> ${newNetworking}`);
  }
  if (newState.status === VoiceConnectionStatus.Disconnected) {
    details.push(`reason=${formatDisconnectReason(newState.reason)}`);
    if (newState.closeCode !== undefined) {
      details.push(`close_code=${newState.closeCode}`);
    }
  }
  return details.join("; ");
}

function describeVoiceConnectionState(connection) {
  const state = connection.state;
  const packets = Reflect.get(connection, "packets");
  const details = [
    `status=${state.status}`,
    `networking=${describeNetworkingState(Reflect.get(state, "networking")?.state)}`,
  ];
  if (packets !== undefined) {
    details.push(`server_packet=${packets.server === undefined ? "no" : "yes"}`);
    details.push(`state_packet=${packets.state === undefined ? "no" : "yes"}`);
  }
  if (state.status === VoiceConnectionStatus.Disconnected) {
    details.push(`reason=${formatDisconnectReason(state.reason)}`);
    if (state.closeCode !== undefined) {
      details.push(`close_code=${state.closeCode}`);
    }
  }
  return details.join(" ");
}

function describeNetworkingState(state) {
  if (state === undefined) {
    return "none";
  }
  const labels = [
    "OpeningWs",
    "Identifying",
    "UdpHandshaking",
    "SelectingProtocol",
    "Ready",
    "Resuming",
    "Closed",
  ];
  const details = [labels[state.code] ?? `unknown(${state.code})`];
  if (Reflect.has(state, "ws")) {
    details.push("ws");
  }
  if (Reflect.has(state, "udp")) {
    details.push("udp");
  }
  if (Reflect.has(state, "connectionData")) {
    details.push("connectionData");
  }
  return details.join("+");
}

function formatDisconnectReason(reason) {
  switch (reason) {
    case 0:
      return "WebSocketClose";
    case 1:
      return "AdapterUnavailable";
    case 2:
      return "EndpointRemoved";
    case 3:
      return "Manual";
    case undefined:
      return "unknown";
    default:
      return String(reason);
  }
}

function formatWebSocketCloseCode(code) {
  const labels = {
    1000: "NormalClosure",
    1001: "GoingAway",
    1002: "ProtocolError",
    1003: "UnsupportedData",
    1006: "AbnormalClosure",
    4001: "UnknownOpcode",
    4002: "FailedToDecodePayload",
    4003: "NotAuthenticated",
    4004: "AuthenticationFailed",
    4005: "AlreadyAuthenticated",
    4006: "SessionNoLongerValid",
    4009: "SessionTimeout",
    4011: "ServerNotFound",
    4012: "UnknownProtocol",
    4014: "Disconnected",
    4015: "VoiceServerCrashed",
    4016: "UnknownEncryptionMode",
  };
  return `${code} (${labels[code] ?? "unknown"})`;
}

function sanitizeVoiceDebugMessage(message) {
  const sanitized = String(message)
    .replace(/"token":"[^"]*"/g, '"token":"[redacted]"')
    .replace(/"sessionId":"[^"]*"/g, '"sessionId":"[redacted]"')
    .replace(/"session_id":"[^"]*"/g, '"session_id":"[redacted]"');
  return truncate(sanitized, 2_000);
}

async function destroyVoiceConnection(connection, timeoutMs) {
  if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
    connection.destroy();
  }
  await waitForConnectionDestroyed(connection, timeoutMs);
}

function waitForConnectionDestroyed(connection, timeoutMs) {
  if (connection.state.status === VoiceConnectionStatus.Destroyed) {
    return Promise.resolve();
  }

  return new Promise((resolve) => {
    let timeout;
    const onDestroyed = () => cleanup();
    function cleanup() {
      clearTimeout(timeout);
      connection.off(VoiceConnectionStatus.Destroyed, onDestroyed);
      resolve();
    }

    timeout = setTimeout(() => {
      console.warn(
        `Timed out waiting for voice connection teardown; ${describeVoiceConnectionState(connection)}`,
      );
      cleanup();
    }, timeoutMs);
    connection.once(VoiceConnectionStatus.Destroyed, onDestroyed);
  });
}

async function handleSummon(interaction, settings, states, closeState) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (interaction.guild === null || !interaction.inCachedGuild()) {
    await interaction.editReply("Use this command inside a server.");
    return;
  }

  const member = interaction.member;
  const channel = member.voice.channel;
  if (channel === null) {
    await interaction.editReply("Join a voice channel first, then run `/summon`.");
    return;
  }

  const botMember = interaction.guild.members.me ?? (await interaction.guild.members.fetchMe());
  const permissions = channel.permissionsFor(botMember);
  const missingPermissions = [];
  if (!permissions.has(PermissionFlagsBits.Connect)) {
    missingPermissions.push("Connect");
  }
  if (!permissions.has(PermissionFlagsBits.Speak)) {
    missingPermissions.push("Speak");
  }
  if (!permissions.has(PermissionFlagsBits.UseVAD)) {
    missingPermissions.push("Use Voice Activity");
  }
  if (channel.type === ChannelType.GuildStageVoice && !permissions.has(PermissionFlagsBits.MuteMembers)) {
    missingPermissions.push("Mute Members");
  }

  if (missingPermissions.length > 0) {
    const missing = missingPermissions.join(", ");
    console.warn(
      `Cannot join ${channel.name} (${channel.id}) in guild ${interaction.guild.id}; missing permissions: ${missing}`,
    );
    await interaction.editReply(`I need these voice permissions in that channel: ${missing}.`);
    return;
  }

  const existingConnection = getVoiceConnection(interaction.guild.id);
  await closeState(interaction.guild.id);
  if (existingConnection !== undefined) {
    await destroyVoiceConnection(existingConnection, 5_000);
  }
  const unmanagedConnection = getVoiceConnection(interaction.guild.id);
  if (unmanagedConnection !== undefined) {
    await destroyVoiceConnection(unmanagedConnection, 5_000);
  }

  console.log(`Connecting to voice channel ${channel.name} (${channel.id}), type=${channel.type}`);
  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: interaction.guild.id,
    adapterCreator: interaction.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: false,
    debug: true,
    daveEncryption: settings.discordDaveEncryption,
  });
  attachVoiceConnectionDiagnostics(connection, interaction.guild.id);

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 30_000);
  } catch (error) {
    const snapshot = describeVoiceConnectionState(connection);
    connection.destroy();
    console.error(`Could not connect to voice in guild ${interaction.guild.id}; ${snapshot}:`, error);
    await interaction.editReply("I could not connect to that voice channel; check the service logs.");
    return;
  }

  if (channel.type === ChannelType.GuildStageVoice) {
    await botMember.voice.setSuppressed(false).catch((error) => {
      console.warn(`Could not unsuppress bot as a Stage speaker in channel ${channel.id}:`, error);
    });
  }

  states.set(
    interaction.guild.id,
    new GuildSpeechState({
      guildId: interaction.guild.id,
      connection,
      settings,
    }),
  );

  if (channel.rtcRegion !== null) {
    await interaction.editReply(
      `TTS is active in ${channel}. This channel has a voice region override (${channel.rtcRegion}); if audio is silent, set the channel region to Automatic.`,
    );
    return;
  }

  await interaction.editReply(`TTS is active in ${channel}.`);
}

async function handleDismiss(interaction, states, closeState) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (interaction.guildId === null) {
    await interaction.editReply("Use this command inside a server.");
    return;
  }

  const hadState = states.has(interaction.guildId) || getVoiceConnection(interaction.guildId) !== undefined;
  await closeState(interaction.guildId);
  getVoiceConnection(interaction.guildId)?.destroy();
  await interaction.editReply(hadState ? "TTS stopped." : "TTS was not active.");
}

async function handleStatus(interaction, states) {
  if (interaction.guildId === null) {
    await interaction.reply({ content: "Use this command inside a server.", flags: MessageFlags.Ephemeral });
    return;
  }

  const state = states.get(interaction.guildId);
  if (state === undefined || !state.isConnected()) {
    await interaction.reply({ content: "TTS is not active.", flags: MessageFlags.Ephemeral });
    return;
  }

  const channelId = state.connection.joinConfig.channelId;
  await interaction.reply({
    content: `TTS is active in <#${channelId}>; ${state.queueSize()} message(s) queued.`,
    flags: MessageFlags.Ephemeral,
  });
}

async function handleProbe(interaction, states) {
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  if (interaction.guildId === null) {
    await interaction.editReply("Use this command inside a server.");
    return;
  }

  const state = states.get(interaction.guildId);
  if (state === undefined || !state.isConnected()) {
    await interaction.editReply("TTS is not active.");
    return;
  }

  try {
    await state.playProbe();
  } catch (error) {
    console.error(`Discord voice probe failed in guild ${interaction.guildId}:`, error);
    await interaction.editReply("Probe failed; check the service logs for the playback error.");
    return;
  }

  await interaction.editReply(
    "Probe finished. If you did not hear the tone, the TTS file generation path is not the failing part.",
  );
}

async function handleDebug(interaction, settings, states) {
  if (interaction.guild === null || interaction.guildId === null || !interaction.inCachedGuild()) {
    await interaction.reply({ content: "Use this command inside a server.", flags: MessageFlags.Ephemeral });
    return;
  }

  const state = states.get(interaction.guildId);
  if (state === undefined || !state.isConnected()) {
    await interaction.reply({ content: "TTS is not active.", flags: MessageFlags.Ephemeral });
    return;
  }

  const channelId = state.connection.joinConfig.channelId;
  const channel = interaction.guild.channels.cache.get(channelId);
  const botMember = interaction.guild.members.me ?? (await interaction.guild.members.fetchMe());
  const permissions = channel?.permissionsFor(botMember);
  const botVoice = botMember.voice;
  const report = generateDependencyReport()
    .split("\n")
    .filter((line) => line.includes("@discordjs/voice") || line.includes("FFmpeg") || line.includes("DAVE"))
    .join("\n");

  const details = [
    `channel: ${channel?.name ?? "unknown"} (${channelId})`,
    `type: ${channel?.type ?? "unknown"}`,
    `connection_status: ${state.connectionStatus()}`,
    `player_status: ${state.playerStatus()}`,
    `queued: ${state.queueSize()}`,
    `speaker_cooldown_seconds: ${settings.speakerAnnouncementCooldownMs / 1000}`,
    `ping_ws: ${state.connection.ping.ws ?? "unknown"}`,
    `ping_udp: ${state.connection.ping.udp ?? "unknown"}`,
    `rtc_region: ${channel !== undefined && "rtcRegion" in channel ? channel.rtcRegion : null}`,
    `members: ${channel !== undefined && "members" in channel ? channel.members.size : "unknown"}`,
    `bot_mute: ${botVoice.mute}`,
    `bot_deaf: ${botVoice.deaf}`,
    `bot_self_mute: ${botVoice.selfMute}`,
    `bot_self_deaf: ${botVoice.selfDeaf}`,
    `bot_suppress: ${botVoice.suppress}`,
    `connect: ${permissions?.has(PermissionFlagsBits.Connect) ?? false}`,
    `speak: ${permissions?.has(PermissionFlagsBits.Speak) ?? false}`,
    `use_voice_activity: ${permissions?.has(PermissionFlagsBits.UseVAD) ?? false}`,
    `mute_members: ${permissions?.has(PermissionFlagsBits.MuteMembers) ?? false}`,
    `ffmpeg: ${settings.ffmpegExecutable}`,
    `tts_engine: ${settings.ttsEngine}`,
    ...(settings.ttsEngine === "supertonic"
      ? [
        `supertonic_model: ${settings.supertonicModel}`,
        `supertonic_voice: ${settings.supertonicVoice}`,
        `supertonic_steps: ${settings.supertonicSteps}`,
        `supertonic_speed: ${settings.supertonicSpeed}`,
        `supertonic_language: ${settings.supertonicLanguage}`,
      ]
      : []),
    ...(settings.ttsEngine === "kokoro"
      ? [
        `kokoro_model: ${settings.kokoroModel}`,
        `kokoro_voice: ${settings.kokoroVoice}`,
        `kokoro_dtype: ${settings.kokoroDtype}`,
        `kokoro_speed: ${settings.kokoroSpeed}`,
      ]
      : []),
    `dave: ${describeVoiceEncryption(state.connection)}`,
    "",
    report,
  ];

  await interaction.reply({
    content: codeBlock(truncate(details.join("\n"), 1900)),
    flags: MessageFlags.Ephemeral,
  });
}

function truncate(text, maxLength) {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, maxLength - 3)}...`;
}

function codeBlock(text) {
  return `\`\`\`text\n${text}\n\`\`\``;
}

async function waitForVoiceEncryption(connection, timeoutMs) {
  const start = Date.now();
  let snapshot = getVoiceEncryptionSnapshot(connection);
  while (!snapshot.blocksPlayback) {
    if (snapshot.ready) {
      return;
    }
    if (Date.now() - start >= timeoutMs) {
      throw new Error(
        `Discord DAVE media encryption is not ready; refusing to send undecodable voice packets (${snapshot.summary})`,
      );
    }

    await waitForVoiceStateChange(connection, 100);
    snapshot = getVoiceEncryptionSnapshot(connection);
  }

  throw new Error(`Discord voice connection is not ready for playback (${snapshot.summary})`);
}

function waitForVoiceStateChange(connection, timeoutMs) {
  return new Promise((resolve) => {
    let timeout;
    const onStateChange = () => cleanup();
    const onTransitioned = () => cleanup();
    function cleanup() {
      clearTimeout(timeout);
      connection.off("stateChange", onStateChange);
      connection.off("transitioned", onTransitioned);
      resolve();
    }

    timeout = setTimeout(cleanup, timeoutMs);
    connection.once("stateChange", onStateChange);
    connection.once("transitioned", onTransitioned);
  });
}

function describeVoiceEncryption(connection) {
  return getVoiceEncryptionSnapshot(connection).summary;
}

function getVoiceEncryptionSnapshot(connection) {
  const connectionState = connection.state;
  if (connectionState.status !== VoiceConnectionStatus.Ready) {
    return {
      ready: false,
      blocksPlayback: true,
      summary: `connection_status=${connectionState.status}`,
    };
  }

  const networkingState = connectionState.networking?.state;
  const dave = networkingState?.dave;
  if (dave === undefined) {
    return {
      ready: true,
      blocksPlayback: false,
      summary: "disabled",
    };
  }

  const protocol = dave.protocolVersion ?? "unknown";
  const session = dave.session;
  const ready = protocol === 0 || session?.ready === true;
  const status = formatDaveStatus(session?.status);
  const users = [...(networkingState.connectionData?.connectedClients ?? [])];
  const userList = users.length > 0 ? users.join(",") : "none";

  return {
    ready,
    blocksPlayback: false,
    summary: `enabled protocol=${protocol} ready=${ready} status=${status} users=${userList}`,
  };
}

function formatDaveStatus(status) {
  switch (status) {
    case 0:
      return "inactive";
    case 1:
      return "pending";
    case 2:
      return "awaiting_response";
    case 3:
      return "active";
    case undefined:
      return "none";
    default:
      return String(status);
  }
}
