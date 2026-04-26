# AGENTS.md

## Project

This is a Node.js Discord text-to-speech bot. The runtime entrypoint is `src/index.js`, with bot behavior split across `src/bot.js`, `src/audio.js`, `src/tts.js`, `src/config.js`, and `src/sanitizer.js`.

## Setup

Use npm for dependency and command execution:

```bash
npm install
```

The bot expects runtime configuration in `.env`. Do not commit secrets. Required values include `DISCORD_TOKEN` and, when using Piper, `PIPER_MODEL`.

Piper voice models are stored under `voices/` by convention. Piper is still an external CLI; it may be installed system-wide or kept in the existing project `.venv/bin`. When `PIPER_EXECUTABLE=piper`, `src/config.js` prefers `.venv/bin/piper` if it exists.

For service deployments on Ubuntu, install system audio tooling and set `FFMPEG_EXECUTABLE=/usr/bin/ffmpeg` in `.env`:

```bash
sudo apt update
sudo apt install -y ffmpeg libopus0
```

## Running

For local runs:

```bash
npm start
```

The production-style service uses systemd and runs:

```bash
/home/jared/.nvm/versions/node/v25.9.0/bin/node /home/jared/projects/kv26/src/index.js
```

Service management commands:

```bash
sudo systemctl status --no-pager discord-tts-bot.service
sudo systemctl restart discord-tts-bot.service
sudo journalctl -u discord-tts-bot.service -f
```

## Checks

Run these before handing off code changes:

```bash
npm run check
```

## Notes for Future Agents

- Keep source changes scoped to `src` and focused tests under `tests`.
- Preserve `.env`, voice models, and other local runtime artifacts.
- Prefer existing config loading in `src/config.js` over adding new environment parsing paths.
- If the bot joins voice but service playback is silent, check for missing system `ffmpeg`/`libopus0` before changing playback code. If logs show playback started and ffmpeg exited cleanly, try another voice channel to rule out channel-specific Discord voice state. Use `/tts_debug`; a non-empty `rtc_region` means the Discord channel has a voice region override and should usually be reset to Automatic.
- Keep `DISCORD_DAVE_ENCRYPTION=true` for normal bot playback. Discord voice channels require DAVE support as of March 1, 2026. If `/tts_debug` shows `dave: enabled ... ready=false`, the bot is connected but should not send playback until DAVE media encryption is ready.
- If changing startup behavior, update both `README.md` and this file so the systemd service notes stay accurate.
