#!/usr/bin/env python3
"""Persistent Supertonic worker using a JSON-lines stdin/stdout protocol."""

from __future__ import annotations

import argparse
import json
from pathlib import Path
import sys
import time
import traceback
from typing import Any


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run a persistent Supertonic TTS worker")
    parser.add_argument("--model", default="supertonic-3")
    parser.add_argument("--voice", default="M1")
    parser.add_argument("--steps", type=int, default=5)
    parser.add_argument("--speed", type=float, default=1.05)
    parser.add_argument("--language", default="en")
    parser.add_argument("--cache-dir", type=Path, required=True)
    parser.add_argument("--intra-op-threads", type=int)
    parser.add_argument("--inter-op-threads", type=int)
    return parser.parse_args()


def send(payload: dict[str, Any]) -> None:
    print(json.dumps(payload, ensure_ascii=True), flush=True)


def main() -> int:
    args = parse_args()

    try:
        from supertonic import TTS

        started_at = time.monotonic()
        print(
            f"Loading {args.model} from {args.cache_dir} on CPU",
            file=sys.stderr,
            flush=True,
        )
        tts = TTS(
            model=args.model,
            model_dir=args.cache_dir.expanduser(),
            auto_download=True,
            intra_op_num_threads=args.intra_op_threads,
            inter_op_num_threads=args.inter_op_threads,
        )
        voice_style = tts.get_voice_style(args.voice)
        load_seconds = time.monotonic() - started_at
        print(
            f"{args.model} voice {args.voice} ready in {load_seconds:.2f}s",
            file=sys.stderr,
            flush=True,
        )
        send({"type": "ready", "loadSeconds": load_seconds})
    except Exception:
        traceback.print_exc(file=sys.stderr)
        return 1

    for line in sys.stdin:
        if not line.strip():
            continue

        request_id: object = None
        try:
            request = json.loads(line)
            request_id = request.get("id")
            text = request.get("text")
            output_path = request.get("outputPath")
            if not isinstance(request_id, str) or not request_id:
                raise ValueError("request id must be a non-empty string")
            if not isinstance(text, str) or not text:
                raise ValueError("text must be a non-empty string")
            if not isinstance(output_path, str) or not output_path:
                raise ValueError("outputPath must be a non-empty string")

            wav, duration = tts.synthesize(
                text,
                voice_style=voice_style,
                total_steps=args.steps,
                speed=args.speed,
                max_chunk_length=300,
                silence_duration=0.3,
                lang=args.language,
                verbose=False,
            )
            tts.save_audio(wav, output_path)
            duration_seconds = float(duration.reshape(-1)[0])
            send({"id": request_id, "ok": True, "duration": duration_seconds})
        except Exception as error:
            traceback.print_exc(file=sys.stderr)
            send({"id": request_id, "ok": False, "error": str(error)})

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
