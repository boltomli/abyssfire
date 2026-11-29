#!/usr/bin/env python
"""Pre-produce the shipped generated BGM beds: 60 s per scene, beat-aligned OGG.

For every scene in the game's music registry (menu + 5 zones + the homestead) and both
playable music states, this renders one take with the ONNX pipeline and writes:

    public/assets/audio/bgm_gen/<theme>_<state>.ogg      Opus (Ogg), ~60 s
    public/assets/audio/bgm_gen/manifest.json            beat map + prompt per clip

Why beat-aligned: the clip length is snapped to a whole number of bars at the theme's
tempo (so the buffer loops on a downbeat), and the manifest records `bpm`,
`beatsPerBar`, `bars` and the exact `loopStart`/`loopEnd` sample positions. The game
sets those on the loop source, so an encoder's padding can never drift the grid and
later beat-synced transitions (stingers, crossfades on the bar) have a reference.

Runtime layout: the game loads these into `bgm_gen_{theme}_{state}` at startup, the same
keys a live sidecar take uses, so a locally generated take simply replaces the bed.

Run (CPU, ~4 min for the whole pack):
    .venv-cpu/Scripts/python.exe prepare_beds.py
    .venv-cpu/Scripts/python.exe prepare_beds.py --only ember_tower,menu --states explore
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
OUT_DIR = REPO / "public" / "assets" / "audio" / "bgm_gen"

# Tempo per theme, mirroring ZONE_SCORES in src/systems/audio/MusicEngine.ts — the beds
# must sit on the same grid as the procedural score they may replace.
THEME_TEMPO = {
    "menu": (62, 4),
    "emerald_plains": (84, 4),
    "twilight_forest": (76, 3),
    "anvil_mountains": (76, 4),
    "scorching_desert": (90, 4),
    "abyss_rift": (66, 4),
    "ember_tower": (68, 4),
}

TARGET_SECONDS = 60.0
STATES = ("explore", "combat")

# Prompt per theme/state, mirroring ZONE_PROMPT_STYLES + PHASE_PROMPT_STYLES from
# src/systems/audio/MusicPromptComposer.ts (act = "building middle section", threat low).
THEME_LABEL = {
    "menu": "wistful solo piano, slow and quiet",
    "emerald_plains": "warm pastoral fantasy, gentle strings, soft flute and harp",
    "twilight_forest": "calm ambient forest, sparse piano, mysterious night air",
    "anvil_mountains": "epic dwarven forge, low brass, hammered anvil percussion",
    "scorching_desert": "exotic desert caravan, plucked oud, phrygian melodic line",
    "abyss_rift": "dark brooding abyss, dissonant strings, distant choir",
    "ember_tower": "cozy hearthside homestead, warm acoustic guitar, soft humming pad",
}
STATE_LABEL = {
    "explore": "exploration, no drums, spacious arrangement",
    "combat": "driving percussion, tense strings, battle music",
}
ACT_LABEL = "building middle section"


def bar_seconds(bpm: float, beats_per_bar: int) -> float:
    return beats_per_bar * 60.0 / bpm


def plan_bars(bpm: float, beats_per_bar: int, target: float = TARGET_SECONDS) -> tuple[int, float]:
    """Whole bars closest to `target` seconds (so the loop lands on a downbeat)."""
    bar = bar_seconds(bpm, beats_per_bar)
    bars = max(1, int(round(target / bar)))
    return bars, bars * bar


def encode_ogg(wav_path: Path, ogg_path: Path, bitrate: str = "112k") -> None:
    ogg_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg", "-y", "-loglevel", "error",
        "-i", str(wav_path),
        "-c:a", "libopus", "-b:a", bitrate, "-vbr", "on",
        "-ar", "48000", "-ac", "2",
        "-application", "audio",
        str(ogg_path),
    ]
    subprocess.run(cmd, check=True)


def decode_ogg_samples(ogg_path: Path) -> int:
    """Sample count of the encoded file (so loopEnd describes what the browser decodes)."""
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
         "stream=duration,nb_frames", "-of", "json", str(ogg_path)],
        check=True, capture_output=True, text=True,
    ).stdout
    info = json.loads(out)["streams"][0]
    duration = float(info.get("duration") or 0)
    return int(round(duration * 48000))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="", help="comma list of themes (default: all)")
    parser.add_argument("--states", default=",".join(STATES))
    parser.add_argument("--seed", type=int, default=20260214)
    parser.add_argument("--bitrate", default="112k")
    parser.add_argument("--skip-existing", action="store_true")
    parser.add_argument("--manifest-only", action="store_true", help="recompute beat metadata only")
    args = parser.parse_args()

    themes = [t.strip() for t in args.only.split(",") if t.strip()] or list(THEME_TEMPO)
    states = [s.strip() for s in args.states.split(",") if s.strip()]

    missing = [t for t in themes if t not in THEME_TEMPO]
    if missing:
        raise SystemExit(f"unknown theme(s): {missing}")

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    manifest_path = OUT_DIR / "manifest.json"
    manifest = {"version": 1, "sampleRate": 48000, "clips": {}}
    if manifest_path.exists():
        try:
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest.setdefault("clips", {})
        except Exception:
            pass

    if args.manifest_only:
        # Re-derive beat metadata from the plan + the encoded files (no model needed).
        for theme in themes:
            bpm, beats_per_bar = THEME_TEMPO[theme]
            bars, seconds = plan_bars(bpm, beats_per_bar)
            frames = int(round(seconds * 48000))
            for state in states:
                clip_id = f"{theme}_{state}"
                ogg_path = OUT_DIR / f"{clip_id}.ogg"
                if not ogg_path.exists():
                    print(f"[manifest] missing {ogg_path.name}, skipped")
                    continue
                entry = manifest["clips"].setdefault(clip_id, {})
                entry.update({
                    "theme": theme,
                    "state": state,
                    "file": ogg_path.name,
                    "bpm": bpm,
                    "beatsPerBar": beats_per_bar,
                    "bars": bars,
                    "beats": bars * beats_per_bar,
                    "sampleRate": 48000,
                    "loopStart": 0,
                    "loopEnd": frames,
                    "durationSec": round(frames / 48000, 3),
                    "decodedSamples": decode_ogg_samples(ogg_path),
                })
        manifest_path.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
        print(f"[beds] manifest fixed up for {len(manifest['clips'])} clip(s) → {manifest_path}")
        return 0

    from pipeline import Mrt2OnnxPipeline

    pipe = Mrt2OnnxPipeline()
    started = time.perf_counter()
    total = len(themes) * len(states)
    done = 0

    for theme in themes:
        bpm, beats_per_bar = THEME_TEMPO[theme]
        bars, seconds = plan_bars(bpm, beats_per_bar)
        for state in states:
            done += 1
            clip_id = f"{theme}_{state}"
            ogg_path = OUT_DIR / f"{clip_id}.ogg"
            if args.skip_existing and ogg_path.exists() and clip_id in manifest["clips"]:
                print(f"[{done}/{total}] skip {clip_id}")
                continue

            prompt = ", ".join([THEME_LABEL[theme], STATE_LABEL[state], ACT_LABEL])
            t0 = time.perf_counter()
            take = pipe.generate(prompt, seconds=seconds, seed=args.seed, target_seconds=seconds)
            with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tmp:
                tmp_path = Path(tmp.name)
            take.write(tmp_path)
            encode_ogg(tmp_path, ogg_path, args.bitrate)
            tmp_path.unlink(missing_ok=True)

            # Loop window = what we rendered (bar-aligned to the sample). The decoder pays
            # the Opus pre-skip, so the decoded buffer is a few ms longer; looping on the
            # rendered length keeps the grid exact instead of trusting a rounded duration.
            frames = int(round(seconds * 48000))
            decoded = decode_ogg_samples(ogg_path)
            manifest["clips"][clip_id] = {
                "theme": theme,
                "state": state,
                "file": ogg_path.name,
                "bpm": bpm,
                "beatsPerBar": beats_per_bar,
                "bars": bars,
                "beats": bars * beats_per_bar,
                "sampleRate": 48000,
                "loopStart": 0,
                "loopEnd": frames,
                "durationSec": round(frames / 48000, 3),
                "decodedSamples": decoded,
                "prompt": prompt,
                "seed": args.seed,
                "backend": "onnx-mrt2_small",
            }
            manifest_path.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
            print(
                f"[{done}/{total}] {clip_id}: {bars} bars @ {bpm} bpm = {seconds:.3f}s "
                f"→ {ogg_path.name} ({ogg_path.stat().st_size / 1024:.0f} KB), "
                f"render {time.perf_counter() - t0:.0f}s, rtf {take.rtf}"
            )

    manifest_path.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    total_mb = sum(p.stat().st_size for p in OUT_DIR.glob("*.ogg")) / 1e6
    print(
        f"[beds] {len(manifest['clips'])} clip(s), {total_mb:.1f} MB, "
        f"wall {time.perf_counter() - started:.0f}s → {OUT_DIR}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
