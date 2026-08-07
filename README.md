# Discord TTS Bot

A Discord text-to-speech bot built with Node.js, `discord.js`, and `@discordjs/voice`. It joins a voice channel with `/summon`, listens to text messages across the server, and speaks each message into that voice channel. A user in the same voice channel can also send the bot a direct message for private, no-server-trail TTS.

The first message from a speaker is prefixed with their display name. Consecutive messages from the same speaker in the same text channel omit the repeated “user says” prefix until another speaker talks or the channel has been quiet for 60 seconds. The sanitizer removes URLs, Discord mention IDs, custom emoji tags, timestamps, and long numeric ID strings before TTS.

## Runtime Choice

Supertonic 3 is the default CPU TTS backend. The bot starts a persistent Python worker, preloads the model before connecting to Discord, and reuses that process for every message. The model downloads on first use and is cached under `.cache/supertonic3`. The default voice is `M1` with five diffusion steps.

Kokoro-82M remains available through the in-process `kokoro-js` backend. Its default `q8` weights are cached under `.cache/kokoro`.

Piper remains available as an external CLI fallback and eSpeak as a lightweight fallback. For executable settings such as `SUPERTONIC_PYTHON_EXECUTABLE=python` and `PIPER_EXECUTABLE=piper`, the bot automatically prefers the matching executable in `.venv/bin` when present.

The Discord voice stack is now `@discordjs/voice` instead of the Python Discord voice implementation. The current `@discordjs/voice` package requires Node.js 22.12.0 or newer. DAVE end-to-end voice encryption is enabled by default because Discord voice channels require DAVE support as of March 1, 2026.

## Setup

1. Create a Discord application and bot in the Discord Developer Portal.
2. Enable the privileged `Message Content Intent` for the bot.
3. Invite the bot with these scopes and permissions:
   - Scopes: `bot`, `applications.commands`
   - Bot permissions: `View Channels`, `Read Message History`, `Connect`, `Speak`
4. Install Node dependencies:

```bash
npm install
```

5. Install the pinned Supertonic Python dependency:

```bash
test -x .venv/bin/python || uv venv --python 3.12
uv pip install --python .venv/bin/python -r requirements-supertonic.txt
```

Supertonic requires Python 3.9 or newer. The project currently uses Python 3.12.

6. Install system audio tools. FFmpeg must be able to encode Opus:

```bash
sudo apt update
sudo apt install -y ffmpeg libopus0
```

7. Copy the example config:

```bash
cp .env.example .env
```

Set at least:

```dotenv
DISCORD_TOKEN=your_bot_token
DISCORD_GUILD_ID=your_test_server_id
DISCORD_DAVE_ENCRYPTION=true
TTS_ENGINE=supertonic
SUPERTONIC_VOICE=M1
SUPERTONIC_STEPS=5
FFMPEG_EXECUTABLE=/usr/bin/ffmpeg
```

`DISCORD_GUILD_ID` is optional, but useful while developing because guild slash commands sync quickly. Without it, commands are synced globally and can take longer to appear.

## Run

```bash
npm start
```

In Discord:

```text
/summon
/dismiss
/tts_status
/tts_probe
/tts_debug
```

Run `/summon` while you are in a voice channel. After that, the bot will speak text messages from all channels it can see in that server into the summoned voice channel. A direct message to the bot is spoken only when its sender is currently in the bot's voice channel. If the sender shares more than one active bot voice channel, the ambiguous DM is ignored.

Messages are played in the order they are received. While one message is playing, the bot prepares later queued messages in FIFO order to reduce the silence between messages. Set `TTS_SPEAKER_COOLDOWN_SECONDS` to change the 60-second same-speaker announcement cooldown; set it to `0` to announce every message.

## Run as a Service

Use systemd to keep the bot running after reboots. These commands assume the project lives at `/home/jared/projects/kv26` and should run as the `jared` user.

The unit file is also checked in at `deploy/discord-tts-bot.service`.

To install the checked-in unit:

```bash
sudo install -m 0644 deploy/discord-tts-bot.service /etc/systemd/system/discord-tts-bot.service
sudo systemctl daemon-reload
sudo systemctl enable --now discord-tts-bot.service
sudo systemctl status --no-pager discord-tts-bot.service
```

```bash
sudo tee /etc/systemd/system/discord-tts-bot.service >/dev/null <<'EOF'
[Unit]
Description=Discord TTS Bot
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=jared
Group=jared
WorkingDirectory=/home/jared/projects/kv26
Environment=PATH=/home/jared/.nvm/versions/node/v25.9.0/bin:/home/jared/projects/kv26/node_modules/.bin:/home/jared/projects/kv26/.venv/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ExecStart=/home/jared/.nvm/versions/node/v25.9.0/bin/node /home/jared/projects/kv26/src/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo chmod 600 /home/jared/projects/kv26/.env
sudo systemctl daemon-reload
sudo systemctl enable --now discord-tts-bot.service
sudo systemctl status --no-pager discord-tts-bot.service
```

With `TTS_ENGINE=supertonic`, startup waits for the persistent worker to load before the bot connects to Discord. The first startup downloads the model; later starts use the project cache.

If the bot joins voice and the probe finishes but no audio is heard, make sure system FFmpeg is installed and configured:

```bash
sudo apt update
sudo apt install -y ffmpeg libopus0
sed -i 's|^FFMPEG_EXECUTABLE=.*|FFMPEG_EXECUTABLE=/usr/bin/ffmpeg|' /home/jared/projects/kv26/.env
sudo systemctl restart discord-tts-bot.service
```

If `/tts_debug` shows `rtc_region` is set to a specific region, set that Discord voice channel's region override back to Automatic. If `/tts_debug` shows `dave: enabled ... ready=false`, the bot is connected but will wait for DAVE media encryption before sending playback.

Watch logs:

```bash
sudo journalctl -u discord-tts-bot.service -f
```

Restart after code or config changes:

```bash
sudo systemctl restart discord-tts-bot.service
```

## TTS Engines

Recommended Supertonic CPU backend:

```dotenv
TTS_ENGINE=supertonic
SUPERTONIC_PYTHON_EXECUTABLE=python
SUPERTONIC_MODEL=supertonic-3
SUPERTONIC_VOICE=M1
SUPERTONIC_STEPS=5
SUPERTONIC_SPEED=1.05
SUPERTONIC_LANGUAGE=en
SUPERTONIC_CACHE_DIR=.cache/supertonic3
```

`SUPERTONIC_STEPS` accepts 1 through 100; values around 5 through 12 are the practical quality/latency range. `SUPERTONIC_SPEED` accepts 0.7 through 2.0. Optional `SUPERTONIC_INTRA_OP_THREADS` and `SUPERTONIC_INTER_OP_THREADS` values override ONNX Runtime's automatic CPU thread settings. See the [official Supertonic repository](https://github.com/supertone-inc/supertonic) for voices, languages, and model details.

Kokoro backend:

```dotenv
TTS_ENGINE=kokoro
KOKORO_MODEL=onnx-community/Kokoro-82M-v1.0-ONNX
KOKORO_VOICE=af_heart
KOKORO_DTYPE=q8
KOKORO_SPEED=1.0
KOKORO_CACHE_DIR=.cache/kokoro
```

`KOKORO_DTYPE` supports `fp32`, `fp16`, `q8`, `q4`, and `q4f16`; `q8` is the CPU-oriented default. Available Kokoro voices and samples are listed on the [model card](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX#samples).

Piper fallback:

```dotenv
TTS_ENGINE=piper
PIPER_EXECUTABLE=piper
PIPER_MODEL=voices/en_US-lessac-medium.onnx
```

eSpeak fallback:

```dotenv
TTS_ENGINE=espeak
ESPEAK_EXECUTABLE=espeak-ng
ESPEAK_VOICE=en-us
ESPEAK_SPEED=165
```

## Local Checks

```bash
npm run check
```
