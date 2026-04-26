from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv


SUPPORTED_TTS_ENGINES = {"piper", "espeak", "pyttsx3"}


@dataclass(frozen=True)
class Settings:
    discord_token: str
    command_guild_id: int | None
    tts_engine: str
    piper_executable: str
    piper_model: Path | None
    piper_config: Path | None
    piper_speaker: int | None
    piper_length_scale: float | None
    piper_noise_scale: float | None
    piper_noise_w: float | None
    espeak_executable: str
    espeak_voice: str
    espeak_speed: int
    pyttsx3_voice_id: str | None
    pyttsx3_rate: int | None
    ffmpeg_executable: str | None
    max_chars: int
    queue_limit: int
    temp_dir: Path


def load_settings() -> Settings:
    load_dotenv()

    discord_token = _required_str("DISCORD_TOKEN")
    tts_engine = os.getenv("TTS_ENGINE", "piper").strip().lower()
    if tts_engine not in SUPPORTED_TTS_ENGINES:
        supported = ", ".join(sorted(SUPPORTED_TTS_ENGINES))
        raise ValueError(f"TTS_ENGINE must be one of: {supported}")

    settings = Settings(
        discord_token=discord_token,
        command_guild_id=_optional_int("DISCORD_GUILD_ID"),
        tts_engine=tts_engine,
        piper_executable=os.getenv("PIPER_EXECUTABLE", "piper").strip() or "piper",
        piper_model=_optional_path("PIPER_MODEL"),
        piper_config=_optional_path("PIPER_CONFIG"),
        piper_speaker=_optional_int("PIPER_SPEAKER"),
        piper_length_scale=_optional_float("PIPER_LENGTH_SCALE"),
        piper_noise_scale=_optional_float("PIPER_NOISE_SCALE"),
        piper_noise_w=_optional_float("PIPER_NOISE_W"),
        espeak_executable=os.getenv("ESPEAK_EXECUTABLE", "espeak-ng").strip() or "espeak-ng",
        espeak_voice=os.getenv("ESPEAK_VOICE", "en-us").strip() or "en-us",
        espeak_speed=int(os.getenv("ESPEAK_SPEED", "165")),
        pyttsx3_voice_id=_optional_str("PYTTSX3_VOICE_ID"),
        pyttsx3_rate=_optional_int("PYTTSX3_RATE"),
        ffmpeg_executable=_optional_str("FFMPEG_EXECUTABLE"),
        max_chars=int(os.getenv("TTS_MAX_CHARS", "280")),
        queue_limit=int(os.getenv("TTS_QUEUE_LIMIT", "30")),
        temp_dir=Path(os.getenv("TTS_TEMP_DIR", "/tmp/discord-tts-bot")),
    )

    if settings.max_chars < 1:
        raise ValueError("TTS_MAX_CHARS must be at least 1")
    if settings.queue_limit < 1:
        raise ValueError("TTS_QUEUE_LIMIT must be at least 1")
    if settings.tts_engine == "piper" and settings.piper_model is None:
        raise ValueError("PIPER_MODEL is required when TTS_ENGINE=piper")

    return settings


def _required_str(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise ValueError(f"{name} is required")
    return value


def _optional_str(name: str) -> str | None:
    value = os.getenv(name, "").strip()
    return value or None


def _optional_int(name: str) -> int | None:
    value = _optional_str(name)
    return int(value) if value is not None else None


def _optional_float(name: str) -> float | None:
    value = _optional_str(name)
    return float(value) if value is not None else None


def _optional_path(name: str) -> Path | None:
    value = _optional_str(name)
    return Path(value).expanduser() if value is not None else None
