from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Protocol

from .config import Settings


class TTSError(RuntimeError):
    pass


class TTSEngine(Protocol):
    async def synthesize(self, text: str, output_path: Path) -> None:
        ...


class PiperEngine:
    def __init__(self, settings: Settings) -> None:
        if settings.piper_model is None:
            raise TTSError("PIPER_MODEL is required for Piper TTS")

        self.executable = settings.piper_executable
        self.model = settings.piper_model
        self.config = settings.piper_config
        self.speaker = settings.piper_speaker
        self.length_scale = settings.piper_length_scale
        self.noise_scale = settings.piper_noise_scale
        self.noise_w = settings.piper_noise_w

    async def synthesize(self, text: str, output_path: Path) -> None:
        command = [
            self.executable,
            "--model",
            str(self.model),
            "--output_file",
            str(output_path),
        ]
        if self.config is not None:
            command.extend(["--config", str(self.config)])
        if self.speaker is not None:
            command.extend(["--speaker", str(self.speaker)])
        if self.length_scale is not None:
            command.extend(["--length_scale", str(self.length_scale)])
        if self.noise_scale is not None:
            command.extend(["--noise_scale", str(self.noise_scale)])
        if self.noise_w is not None:
            command.extend(["--noise_w", str(self.noise_w)])

        process = await asyncio.create_subprocess_exec(
            *command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await process.communicate(text.encode("utf-8"))
        if process.returncode != 0:
            detail = stderr.decode("utf-8", errors="replace").strip()
            raise TTSError(f"Piper failed with exit code {process.returncode}: {detail}")


class EspeakEngine:
    def __init__(self, settings: Settings) -> None:
        self.executable = settings.espeak_executable
        self.voice = settings.espeak_voice
        self.speed = settings.espeak_speed

    async def synthesize(self, text: str, output_path: Path) -> None:
        command = [
            self.executable,
            "-w",
            str(output_path),
            "-v",
            self.voice,
            "-s",
            str(self.speed),
            text,
        ]
        process = await asyncio.create_subprocess_exec(
            *command,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
        _, stderr = await process.communicate()
        if process.returncode != 0:
            detail = stderr.decode("utf-8", errors="replace").strip()
            raise TTSError(f"eSpeak failed with exit code {process.returncode}: {detail}")


class Pyttsx3Engine:
    def __init__(self, settings: Settings) -> None:
        self.voice_id = settings.pyttsx3_voice_id
        self.rate = settings.pyttsx3_rate

    async def synthesize(self, text: str, output_path: Path) -> None:
        await asyncio.to_thread(self._synthesize_sync, text, output_path)

    def _synthesize_sync(self, text: str, output_path: Path) -> None:
        try:
            import pyttsx3
        except ImportError as exc:
            raise TTSError("pyttsx3 is not installed") from exc

        engine = pyttsx3.init()
        if self.voice_id is not None:
            engine.setProperty("voice", self.voice_id)
        if self.rate is not None:
            engine.setProperty("rate", self.rate)
        engine.save_to_file(text, str(output_path))
        engine.runAndWait()
        engine.stop()

        if not output_path.exists():
            raise TTSError("pyttsx3 did not create an audio file")


def build_tts_engine(settings: Settings) -> TTSEngine:
    if settings.tts_engine == "piper":
        return PiperEngine(settings)
    if settings.tts_engine == "espeak":
        return EspeakEngine(settings)
    if settings.tts_engine == "pyttsx3":
        return Pyttsx3Engine(settings)
    raise TTSError(f"Unsupported TTS engine: {settings.tts_engine}")
