# Discord TTS Bot

A Discord text-to-speech bot built with Node.js, `discord.js`, and `@discordjs/voice`. It joins a voice channel with `/summon`, listens to text messages across the server, and speaks each message into that voice channel. It can also speak direct messages it receives into the active voice connection.

Spoken text is prefixed with the sender's display name. The sanitizer removes URLs, Discord mention IDs, custom emoji tags, timestamps, and long numeric ID strings before TTS.

## Runtime Choice

Use Piper for the best CPU-friendly local voice quality. eSpeak is available as a lightweight fallback. Piper is still an external CLI, so it can be installed system-wide or kept in the existing project `.venv/bin`. When `PIPER_EXECUTABLE=piper`, the bot will use `.venv/bin/piper` automatically if it exists.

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

5. Install system audio tools. FFmpeg must be able to encode Opus:

```bash
sudo apt update
sudo apt install -y ffmpeg libopus0
```

6. Download or keep a Piper voice model under `voices/`.

7. Copy the example config:

```bash
cp .env.example .env
```

Set at least:

```dotenv
DISCORD_TOKEN=your_bot_token
DISCORD_GUILD_ID=your_test_server_id
DISCORD_DAVE_ENCRYPTION=true
PIPER_MODEL=voices/en_US-lessac-medium.onnx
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

Run `/summon` while you are in a voice channel. After that, the bot will speak text messages from all channels it can see in that server into the summoned voice channel. Direct messages to the bot are spoken into the only active voice connection, or into the active connection whose voice channel currently contains the DM sender when multiple servers are active.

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

If the bot joins voice and the probe finishes but no audio is heard, make sure system FFmpeg is installed and configured:

```bash
sudo apt update
sudo apt install -y ffmpeg libopus0
sed -i 's|^FFMPEG_EXECUTABLE=.*|FFMPEG_EXECUTABLE=/usr/bin/ffmpeg|' /home/jared/projects/kv26/.env
sudo systemctl restart discord-tts-bot.service
```

If `/tts_debug` shows `rtc_region` is set to a specific region, set that Discord voice channel's region override back to Automatic. If `/tts_debug` shows `dave: enabled ... ready=false`, leave `DISCORD_DAVE_ENCRYPTION=false` unless you are explicitly testing Discord voice E2EE.

Watch logs:

```bash
sudo journalctl -u discord-tts-bot.service -f
```

Restart after code or config changes:

```bash
sudo systemctl restart discord-tts-bot.service
```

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

## Local Checks

```bash
npm run check
```
