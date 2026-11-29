#!/usr/bin/env python
"""Warm Magenta RealTime 2 worker for Abyssfire's music server.

Reads one JSON request per line on stdin, writes one JSON response per line on
stdout. The model is loaded **once** (≈15 s on CPU, plus the first-call JIT), so a
long game session pays that cost a single time instead of once per take.

Protocol
    → startup:  {"type": "ready", "model": "mrt2_small", "loadS": 15.0}
    ← request:  {"prompt": "...", "durationS": 20, "out": "/path/to/take.wav"}
    → response: {"type": "result", "path": "...", "generateS": 130.2, "embedS": 0.4}
                {"type": "error", "error": "traceback ..."}

Usage (normally spawned by server.mjs):
    .venv/Scripts/python mrt_worker.py --toolkit <mrt-toolkit clone> --model mrt2_small

mrt-toolkit: https://github.com/boltomli/mrt-toolkit
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import traceback

FRAMES_PER_S = 25  # 25 SpectroStream frames = 1 s @ 48 kHz
CFG_SCALES = {"musiccoca": 3.0, "notes": 0.1, "drums": 1.0}


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--toolkit", default="", help="mrt-toolkit checkout to add to sys.path (optional); https://github.com/boltomli/mrt-toolkit")
    parser.add_argument("--model", default="mrt2_small")
    parser.add_argument("--temperature", type=float, default=1.3)
    parser.add_argument("--top-k", type=int, default=40)
    args = parser.parse_args()

    if args.toolkit and args.toolkit not in sys.path:
        sys.path.insert(0, args.toolkit)

    from magenta_rt import MagentaRT2Jax  # noqa: E402  (needs the path above)
    from magenta_rt.config import MUSICCOCA  # noqa: E402

    started = time.perf_counter()
    mrt = MagentaRT2Jax(size=args.model)
    emit({"type": "ready", "model": args.model, "loadS": round(time.perf_counter() - started, 1)})

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError as exc:
            emit({"type": "error", "error": f"bad request: {exc}"})
            continue

        try:
            prompt = str(request["prompt"]).strip()
            duration_s = float(request["durationS"])
            out = str(request["out"])

            t0 = time.perf_counter()
            embedding = mrt.embed_style(prompt, use_mapper=True)
            embed_s = time.perf_counter() - t0

            t0 = time.perf_counter()
            wav, _ = mrt.generate(
                conditioning={MUSICCOCA.key: embedding},
                frames=int(duration_s * FRAMES_PER_S),
                temperature=args.temperature,
                top_k=args.top_k,
                cfg_scales=CFG_SCALES,
            )
            generate_s = time.perf_counter() - t0
            wav.write(out)
            emit({
                "type": "result",
                "path": out,
                "audioS": round(duration_s, 1),
                "embedS": round(embed_s, 1),
                "generateS": round(generate_s, 1),
                "rtf": round(generate_s / duration_s, 2) if duration_s else None,
            })
        except Exception:  # keep the worker alive: report the take as failed
            emit({"type": "error", "error": traceback.format_exc(limit=4)})

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
