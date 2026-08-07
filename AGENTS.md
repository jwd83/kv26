# AGENTS.md

## Project

This is a Node.js Discord text-to-speech bot. The runtime entrypoint is `src/index.js`, with bot behavior split across `src/bot.js`, `src/audio.js`, `src/tts.js`, `src/config.js`, `src/sanitizer.js`, and the ordered playback helpers in `src/speech.js`. Supertonic uses the persistent Node bridge in `src/supertonic.js` and Python worker in `src/supertonic_worker.py`.

## Setup

Use npm for dependency and command execution:

```bash
npm install
```

Install the pinned Supertonic dependency in the project virtualenv:

```bash
test -x .venv/bin/python || uv venv --python 3.12
uv pip install --python .venv/bin/python -r requirements-supertonic.txt
```

The bot expects runtime configuration in `.env`. Do not commit secrets. `DISCORD_TOKEN` is required. Supertonic 3 is the default CPU TTS backend; its model downloads on first use and is cached under `.cache/supertonic3` by default. When using Piper instead, `PIPER_MODEL` is required.

Piper voice models are stored under `voices/` by convention. Piper is still an external CLI; it may be installed system-wide or kept in the existing project `.venv/bin`. For executable settings, `src/config.js` prefers a matching executable in `.venv/bin` if one exists.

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

When Supertonic is selected, startup preloads its persistent worker before connecting to Discord.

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
- Preserve `.env`, model caches, voice models, and other local runtime artifacts.
- Keep Supertonic in its persistent Python worker so ONNX sessions are loaded once and reused; do not spawn the CLI per message.
- Keep Kokoro inference in-process so the model is loaded once and reused; do not spawn a fresh model process per message.
- Prefer existing config loading in `src/config.js` over adding new environment parsing paths.
- If the bot joins voice but service playback is silent, check for missing system `ffmpeg`/`libopus0` before changing playback code. If logs show playback started and ffmpeg exited cleanly, try another voice channel to rule out channel-specific Discord voice state. Use `/tts_debug`; a non-empty `rtc_region` means the Discord channel has a voice region override and should usually be reset to Automatic.
- Keep `DISCORD_DAVE_ENCRYPTION=true` for normal bot playback. Discord voice channels require DAVE support as of March 1, 2026. If `/tts_debug` shows `dave: enabled ... ready=false`, the bot is connected but should not send playback until DAVE media encryption is ready.
- If changing startup behavior, update both `README.md` and this file so the systemd service notes stay accurate.
