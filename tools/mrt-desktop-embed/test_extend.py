#!/usr/bin/env python
"""Checks for `musical_extend.py` — the short-core + varied-repeat filler.

Verifies the properties we rely on, without listing:

* the extended take is as long as requested (± one fade),
* loop points do not click (end→start and core splices),
* repeats are actually varied (not a copy-paste loop),
* level stays in the same ballpark as the core and never clips,
* planning picks 4–8 repeats and lands on the 40 ms frame grid.

Run:  .venv-cpu/Scripts/python.exe -u test_extend.py
"""

from __future__ import annotations

import sys

import numpy as np

from musical_extend import MAX_REPEATS, MIN_REPEATS, crossfade_loop, extend_take, plan_take

SR = 48000
FAILS: list[str] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    print(f"{'PASS' if ok else 'FAIL'}  {name}{('  ' + detail) if detail else ''}")
    if not ok:
        FAILS.append(name)


def synth_core(seconds: float = 4.8, seed: int = 3) -> np.ndarray:
    """A little chord + arpeggio bed, int16 stereo, no noise-only content."""
    rng = np.random.default_rng(seed)
    n = int(seconds * SR)
    t = np.arange(n) / SR
    out = np.zeros((n, 2))
    for freq, amp in [(220.0, 0.18), (277.18, 0.10), (329.63, 0.08)]:
        vibrato = 1 + 0.002 * np.sin(2 * np.pi * 5.2 * t)
        out[:, 0] += amp * np.sin(2 * np.pi * freq * vibrato * t)
        out[:, 1] += amp * np.sin(2 * np.pi * freq * 1.002 * vibrato * t + 0.7)
    for beat in np.arange(0, seconds, 0.6):
        start = int(beat * SR)
        length = min(int(0.35 * SR), n - start)
        env = np.exp(-np.linspace(0, 6, length))
        out[start:start + length, 0] += 0.22 * env * np.sin(2 * np.pi * 880 * np.arange(length) / SR)
        out[start:start + length, 1] += 0.22 * env * np.sin(2 * np.pi * 1318.5 * np.arange(length) / SR)
    out += rng.normal(0, 0.0015, out.shape)
    return np.round(np.clip(out, -1, 1) * 32767).astype(np.int16)


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean((x.astype(np.float64) / 32768.0) ** 2)))


def seam_jump(x: np.ndarray) -> float:
    """Sample-to-sample delta at the loop point, normalised by the take's own deltas."""
    d = np.abs(np.diff(x.astype(np.float64), axis=0)).mean()
    return float(abs(float(x[0, 0]) - float(x[-1, 0])) / max(d, 1e-9))


def main() -> int:
    # planning
    for total, expected in [(20.0, (5.0, 4)), (8.0, (2.0, 4)), (40.0, (5.0, 8)), (6.0, (1.5, 4))]:
        core, repeats = plan_take(total)
        check(
            f"plan {total:>4}s → {core:.2f}s × {repeats}",
            MIN_REPEATS <= repeats <= MAX_REPEATS and abs(core * repeats - total) < 0.5,
            f"(core {core:.2f}s × {repeats} = {core * repeats:.2f}s)",
        )
        check(
            f"core {core:.2f}s sits on the 40 ms frame grid",
            abs(core * 25 - round(core * 25)) < 1e-9,
        )
    check("planned repeats always in 4..8", all(
        MIN_REPEATS <= plan_take(total)[1] <= MAX_REPEATS for total in (3, 5, 9, 12, 20, 30, 60, 120)
    ))

    core = synth_core()
    core_seconds = core.shape[0] / SR
    seed = 1234
    extended = extend_take(core, 4, seed=seed, log=lambda *_: None)

    # length: repeats × crossfaded core length (± one fade window)
    fade = int(SR * 0.14)
    expected = 4 * (core.shape[0] - fade) - fade
    check(
        "length matches repeats × core",
        abs(extended.shape[0] - expected) <= 2 * fade,
        f"{extended.shape[0] / SR:.2f}s vs {expected / SR:.2f}s",
    )
    check("stereo int16 output", extended.dtype == np.int16 and extended.shape[1] == 2)
    check("no clipping", int(np.max(np.abs(extended.astype(np.int32)))) <= 32767)
    check(
        "level close to the core (within 3 dB)",
        abs(20 * np.log10(rms(extended) / max(rms(core), 1e-9))) < 3.0,
        f"core {rms(core):.4f} → extended {rms(extended):.4f}",
    )

    # loop seams: the game loops this buffer, so end→start must not click
    jump = seam_jump(extended)
    check("end→start seam is smooth", jump < 6.0, f"jump = {jump:.2f} × mean delta")
    core_loop = crossfade_loop(core.astype(np.float64), fade)
    check("core splice seam is smooth", seam_jump(np.round(core_loop)) < 6.0)

    # variation: repeats must differ from a plain copy-paste
    seg = expected // 4
    segments = [extended[i * seg:(i + 1) * seg, 0].astype(np.float64) for i in range(3)]
    diffs = []
    for index in range(1, 3):
        a, b = segments[0][:min(len(segments[0]), len(segments[index]))], segments[index][:min(len(segments[0]), len(segments[index]))]
        diffs.append(float(np.corrcoef(a, b)[0, 1]))
    check(
        "repeats are varied, not copies",
        all(corr < 0.999 for corr in diffs),
        "correlation " + ", ".join(f"{c:.4f}" for c in diffs),
    )

    # deterministic
    again = extend_take(core, 4, seed=seed, log=lambda *_: None)
    check("deterministic for the same seed", np.array_equal(extended, again))

    # bar-aligned beds: an exact sample target must be honoured to the sample
    for target in (2880000, 2792727, 2880001):
        exact = extend_take(core, 8, seed=seed, target_samples=target, log=lambda *_: None)
        check(f"target {target} samples honoured", exact.shape[0] == target, f"got {exact.shape[0]}")
        check(f"target {target} still loops seamlessly", seam_jump(exact) < 6.0)

    # 20 s target costs a ~5 s core
    core_s, repeats = plan_take(20)
    check("20 s take renders a ≈5 s core", abs(core_s - 5.0) < 0.05 and repeats == 4, f"{core_s}s × {repeats}")

    print()
    if FAILS:
        print(f"{len(FAILS)} check(s) failed: {', '.join(FAILS)}")
        return 1
    print("ALL EXTEND CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
