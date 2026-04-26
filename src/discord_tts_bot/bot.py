from __future__ import annotations

import asyncio
import logging
import shutil
import uuid
from dataclasses import dataclass
from pathlib import Path

import discord
from discord import app_commands
from discord.ext import commands

from .config import Settings, load_settings
from .sanitizer import sanitize_message_text, sanitize_speaker_handle
from .tts import TTSEngine, build_tts_engine


LOGGER = logging.getLogger(__name__)


@dataclass(frozen=True)
class SpeechItem:
    text: str
    message_id: int
    channel_name: str


class GuildSpeechState:
    def __init__(
        self,
        *,
        bot: commands.Bot,
        guild_id: int,
        voice_client: discord.VoiceClient,
        tts_engine: TTSEngine,
        ffmpeg_executable: str,
        temp_dir: Path,
        queue_limit: int,
    ) -> None:
        self.bot = bot
        self.guild_id = guild_id
        self.voice_client = voice_client
        self.tts_engine = tts_engine
        self.ffmpeg_executable = ffmpeg_executable
        self.temp_dir = temp_dir
        self.queue: asyncio.Queue[SpeechItem] = asyncio.Queue(maxsize=queue_limit)
        self.worker_task = asyncio.create_task(self._worker(), name=f"tts-worker-{guild_id}")

    async def enqueue(self, item: SpeechItem) -> bool:
        try:
            self.queue.put_nowait(item)
        except asyncio.QueueFull:
            LOGGER.warning(
                "Dropping TTS message %s in guild %s because the queue is full",
                item.message_id,
                self.guild_id,
            )
            return False
        return True

    async def close(self, *, disconnect: bool = True) -> None:
        self.worker_task.cancel()
        try:
            await self.worker_task
        except asyncio.CancelledError:
            pass

        if self.voice_client.is_playing() or self.voice_client.is_paused():
            self.voice_client.stop()
        if disconnect and self.voice_client.is_connected():
            await self.voice_client.disconnect(force=True)

    async def _worker(self) -> None:
        while True:
            item = await self.queue.get()
            try:
                await self._speak(item)
            except Exception:
                LOGGER.exception("Failed to speak message %s", item.message_id)
            finally:
                self.queue.task_done()

    async def _speak(self, item: SpeechItem) -> None:
        if not self.voice_client.is_connected():
            return

        while self.voice_client.is_playing() or self.voice_client.is_paused():
            await asyncio.sleep(0.1)

        self.temp_dir.mkdir(parents=True, exist_ok=True)
        output_path = self.temp_dir / f"{self.guild_id}-{uuid.uuid4().hex}.wav"

        try:
            await self.tts_engine.synthesize(item.text, output_path)
            if not self.voice_client.is_connected():
                return

            finished = asyncio.Event()

            def after_playback(error: Exception | None) -> None:
                if error is not None:
                    LOGGER.error("Discord audio playback failed: %s", error)
                self.bot.loop.call_soon_threadsafe(finished.set)

            source = discord.FFmpegOpusAudio(
                str(output_path),
                executable=self.ffmpeg_executable,
                bitrate=64,
            )
            self.voice_client.play(source, after=after_playback)
            await finished.wait()
        finally:
            output_path.unlink(missing_ok=True)


def create_bot(settings: Settings) -> commands.Bot:
    intents = discord.Intents.default()
    intents.guilds = True
    intents.messages = True
    intents.message_content = True
    intents.voice_states = True

    bot = commands.Bot(command_prefix=commands.when_mentioned, intents=intents)
    tts_engine = build_tts_engine(settings)
    ffmpeg_executable = resolve_ffmpeg_executable(settings.ffmpeg_executable)
    states: dict[int, GuildSpeechState] = {}
    command_guild = discord.Object(id=settings.command_guild_id) if settings.command_guild_id else None
    bot_synced = False

    async def close_state(guild_id: int, *, disconnect: bool = True) -> None:
        state = states.pop(guild_id, None)
        if state is not None:
            await state.close(disconnect=disconnect)

    @bot.event
    async def on_ready() -> None:
        nonlocal bot_synced
        if not bot_synced:
            if command_guild is not None:
                await bot.tree.sync(guild=command_guild)
                LOGGER.info("Synced slash commands to guild %s", settings.command_guild_id)
            else:
                await bot.tree.sync()
                LOGGER.info("Synced global slash commands")
            bot_synced = True

        LOGGER.info("Logged in as %s", bot.user)

    @bot.event
    async def on_message(message: discord.Message) -> None:
        if message.author.bot or message.guild is None:
            return

        state = states.get(message.guild.id)
        if state is None or not state.voice_client.is_connected():
            return

        clean_text = sanitize_message_text(message.clean_content, max_chars=settings.max_chars)
        if not clean_text:
            return

        speaker = sanitize_speaker_handle(message.author.display_name)
        speech_text = f"{speaker} says {clean_text}"
        channel_name = getattr(message.channel, "name", "unknown")
        await state.enqueue(
            SpeechItem(
                text=speech_text,
                message_id=message.id,
                channel_name=channel_name,
            )
        )

    @bot.event
    async def on_voice_state_update(
        member: discord.Member,
        before: discord.VoiceState,
        after: discord.VoiceState,
    ) -> None:
        if bot.user is None or member.id != bot.user.id:
            return
        if before.channel is not None and after.channel is None:
            await close_state(member.guild.id, disconnect=False)

    @bot.tree.command(
        name="summon",
        description="Join your current voice channel and start speaking server messages.",
        guild=command_guild,
    )
    async def summon(interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)

        if interaction.guild is None or not isinstance(interaction.user, discord.Member):
            await interaction.followup.send("Use this command inside a server.")
            return

        voice_state = interaction.user.voice
        if voice_state is None or voice_state.channel is None:
            await interaction.followup.send("Join a voice channel first, then run `/summon`.")
            return

        channel = voice_state.channel
        permissions = channel.permissions_for(interaction.guild.me)
        if not permissions.connect or not permissions.speak:
            await interaction.followup.send("I need Connect and Speak permissions in that voice channel.")
            return

        current_voice = interaction.guild.voice_client
        if current_voice is not None and current_voice.is_connected():
            await current_voice.move_to(channel)
            voice_client = current_voice
        else:
            voice_client = await channel.connect()

        old_state = states.pop(interaction.guild.id, None)
        if old_state is not None:
            await old_state.close(disconnect=False)

        states[interaction.guild.id] = GuildSpeechState(
            bot=bot,
            guild_id=interaction.guild.id,
            voice_client=voice_client,
            tts_engine=tts_engine,
            ffmpeg_executable=ffmpeg_executable,
            temp_dir=settings.temp_dir,
            queue_limit=settings.queue_limit,
        )

        await interaction.followup.send(f"TTS is active in {channel.mention}.")

    @bot.tree.command(
        name="dismiss",
        description="Stop TTS and leave the voice channel.",
        guild=command_guild,
    )
    async def dismiss(interaction: discord.Interaction) -> None:
        await interaction.response.defer(ephemeral=True, thinking=True)

        if interaction.guild is None:
            await interaction.followup.send("Use this command inside a server.")
            return

        had_state = interaction.guild.id in states
        await close_state(interaction.guild.id)

        voice_client = interaction.guild.voice_client
        if voice_client is not None and voice_client.is_connected():
            await voice_client.disconnect(force=True)
            had_state = True

        if had_state:
            await interaction.followup.send("TTS stopped.")
        else:
            await interaction.followup.send("TTS was not active.")

    @bot.tree.command(
        name="tts_status",
        description="Show whether TTS is active in this server.",
        guild=command_guild,
    )
    async def tts_status(interaction: discord.Interaction) -> None:
        if interaction.guild is None:
            await interaction.response.send_message("Use this command inside a server.", ephemeral=True)
            return

        state = states.get(interaction.guild.id)
        if state is None or not state.voice_client.is_connected():
            await interaction.response.send_message("TTS is not active.", ephemeral=True)
            return

        channel = state.voice_client.channel
        queued = state.queue.qsize()
        await interaction.response.send_message(
            f"TTS is active in {channel.mention}; {queued} message(s) queued.",
            ephemeral=True,
        )

    return bot


def resolve_ffmpeg_executable(configured: str | None) -> str:
    if configured:
        return configured

    system_ffmpeg = shutil.which("ffmpeg")
    if system_ffmpeg is not None:
        return system_ffmpeg

    try:
        import imageio_ffmpeg
    except ImportError:
        return "ffmpeg"

    return imageio_ffmpeg.get_ffmpeg_exe()


def main() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )
    settings = load_settings()

    bot = create_bot(settings)
    bot.run(settings.discord_token)
