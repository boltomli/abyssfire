#!/usr/bin/env python
"""Precompute MusicCoCa style tokens for every prompt the game can emit.

MusicCoCa (text encoder + mapper + vector quantizer, ~550 MB of ONNX/TFLite) only
turns a prompt into 12 RVQ style tokens. The game's prompts come from a fixed
vocabulary (zone × music state × act × threat — see
`src/systems/audio/MusicPromptComposer.ts`), so the tokens can be computed once on
the dev machine and shipped as a few KB. `list-prompts.ts` produces the prompt list
straight from the TypeScript source, so the two never drift.

Dev-time only: needs the JAX model (`magenta_rt` + checkpoints). Run it with the
mrt-toolkit venv:

    <mrt-toolkit>/.venv/Scripts/python tools/mrt-desktop-embed/prepare_style_tokens.py \
        --prompts /tmp/prompts.json --out tools/mrt-desktop-embed/style-tokens.json
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--prompts", required=True, help="JSON array of prompt strings (list-prompts.ts output)")
    parser.add_argument("--out", default=str(HERE / "style-tokens.json"))
    parser.add_argument("--model", default="mrt2_small")
    args = parser.parse_args()

    prompts = json.loads(Path(args.prompts).read_text(encoding="utf-8"))
    if not isinstance(prompts, list) or not prompts:
        raise SystemExit("prompts file must be a non-empty JSON array")

    from magenta_rt import MagentaRT2Jax

    started = time.perf_counter()
    mrt = MagentaRT2Jax(size=args.model)
    print(f"[tokens] model loaded in {time.perf_counter() - started:.1f}s · {len(prompts)} prompts", flush=True)

    table: dict[str, list[int]] = {}
    t0 = time.perf_counter()
    for index, prompt in enumerate(prompts, 1):
        embedding = mrt.embed_style(prompt, use_mapper=True)
        tokens = [int(t) for t in mrt.tokenize_style(embedding).tolist()]
        table[prompt] = tokens
        if index % 12 == 0 or index == len(prompts):
            print(f"[tokens] {index}/{len(prompts)} · {time.perf_counter() - t0:.1f}s", flush=True)

    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        json.dumps({"model": args.model, "count": len(table), "prompts": table}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    print(f"[tokens] wrote {out} ({out.stat().st_size / 1024:.1f} KB, {len(table)} prompts)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
