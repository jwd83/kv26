# Discord TTS Bot

A small Discord bot that joins a voice channel with `/summon`, listens to text messages across the server, and speaks each message into that voice channel. Spoken text is prefixed with the sender's display name, and the sanitizer removes URLs, Discord mention IDs, custom emoji tags, timestamps, and long numeric ID strings before TTS.

## Runtime Choice

Use Piper for the best CPU-friendly local voice quality. eSpeak and pyttsx3 are included as fallback engines, but Piper is the intended default.

## Setup

1. Create a Discord application and bot in the Discord Developer Portal.
2. Enable the privileged `Message Content Intent` for the bot.
3. Invite the bot with these scopes and permissions:
   - Scopes: `bot`, `applications.commands`
   - Bot permissions: `View Channels`, `Read Message History`, `Connect`, `Speak`
4. Install dependencies with uv:

```bash
uv sync --extra piper --group dev
```

The bot will use system `ffmpeg` if it is installed. If not, it falls back to the bundled `imageio-ffmpeg` binary from the Python environment.

5. Download a Piper voice model:

```bash
uv run python -m piper.download_voices en_US-lessac-medium --download-dir voices
```

6. Copy the example config:

```bash
cp .env.example .env
```

Set at least:

```dotenv
DISCORD_TOKEN=your_bot_token
DISCORD_GUILD_ID=your_test_server_id
PIPER_MODEL=voices/en_US-lessac-medium.onnx
```

`DISCORD_GUILD_ID` is optional, but useful while developing because guild slash commands sync quickly. Without it, commands are synced globally and can take longer to appear.

## Run

```bash
uv run discord-tts-bot
```

In Discord:

```text
/summon
/dismiss
/tts_status
```

Run `/summon` while you are in a voice channel. After that, the bot will speak text messages from all channels it can see in that server into the summoned voice channel.

## TTS Engines

Recommended:

```dotenv
TTS_ENGINE=piper
PIPER_EXECUTABLE=piper
PIPER_MODEL=voices/en_US-lessac-medium.onnx
```

Lightweight fallback:

```dotenv
TTS_ENGINE=espeak
ESPEAK_EXECUTABLE=espeak-ng
ESPEAK_VOICE=en-us
ESPEAK_SPEED=165
```

System voice fallback:

```dotenv
TTS_ENGINE=pyttsx3
PYTTSX3_RATE=175
```

## Local Checks

```bash
uv run pytest
uv run python -m compileall src tests
```
