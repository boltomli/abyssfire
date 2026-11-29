#!/usr/bin/env python
"""Musical extension: turn one short generated take into a longer, varied bed.

CPU generation runs at RTF ≈ 5, so asking the model for a full 20 s take costs
~100 s of compute. Instead we generate a short **core** (a few bars), then fill the
requested duration by repeating it 4–8 times with musically safe variation and
seamless loop points:

* equal-power crossfade of the core's tail into its head, so splices cannot click;
* per-repeat "arrangement" moves that stay in key and in tempo — spectral tilt
  (opening up / backing off), mid-side width, a short chorus delay, small level
  moves, and a gentle intensity arc across the whole take;
* the assembled track is crossfaded tail→head as well, because the game loops it.

No pitch or time stretching is applied, so nothing can drift out of key or lose the
grid. Deterministic per prompt (seed), so a cached take is reproducible.
"""

from __future__ import annotations

import numpy as np

SAMPLE_RATE = 48000
_FRAME = SAMPLE_RATE // 25  # 1920 samples = one 40 ms model frame

# Core length: 4 bars at 100 BPM (2 at 50, 8 at 200) — a musical unit at the 25 Hz
# frame grid, short enough to render in ~25 s.
DEFAULT_CORE_SECONDS = 4.8
MIN_REPEATS = 4
MAX_REPEATS = 8
# Loop crossfade length; the filler eats this much per splice, so the core is
# lengthened to land on the requested total (see `core_frames_for`).
LOOP_FADE_SECONDS = 0.14


def plan_take(total_seconds: float, core_seconds: float = DEFAULT_CORE_SECONDS) -> tuple[float, int]:
    """Split a requested duration into (core seconds, repeats)."""
    total = max(1.0, float(total_seconds))
    repeats = int(round(total / max(0.5, core_seconds)))
    repeats = max(MIN_REPEATS, min(MAX_REPEATS, repeats))
    core = total / repeats
    # Snap the core to the model's frame grid so loop points sit on 40 ms frames.
    core_frames = max(1, int(round(core * 25)))
    core = core_frames / 25
    return core, repeats


def core_frames_for(total_seconds: float, repeats: int) -> int:
    """Model frames to render so `repeats` splices land on `total_seconds`.

    Splice arithmetic: out = repeats × (core − fade) − fade, so the core has to
    carry the fades that get dropped at every seam plus the final one.
    """
    target = total_seconds * SAMPLE_RATE
    fade = LOOP_FADE_SECONDS * SAMPLE_RATE
    core_samples = (target + fade * (repeats + 1)) / max(1, repeats)
    return max(1, int(round(core_samples / _FRAME)))


def _equal_power(n: int) -> tuple[np.ndarray, np.ndarray]:
    """Fade-in / fade-out curves that sum to constant power."""
    t = np.linspace(0.0, np.pi / 2, max(2, n), dtype=np.float64)
    return np.sin(t) ** 2, np.cos(t) ** 2


def crossfade_loop(mono_stereo: np.ndarray, fade_samples: int) -> np.ndarray:
    """Blend the tail into the head so `out[-1] → out[0]` is seamless.

    The output keeps `x[:-fade]`; its first `fade` samples start as the discarded
    tail (which is what naturally followed sample `x[-fade-1]`) and morph into the
    head, so wrapping from the last sample back to the first is continuous.
    """
    x = mono_stereo.astype(np.float64)
    fade = int(min(max(1, fade_samples), x.shape[0] // 4))
    body = x[:-fade].copy()
    tail = x[-fade:]
    fade_in, fade_out = _equal_power(fade)  # sin² / cos²
    body[:fade] = x[:fade] * fade_in[:, None] + tail * fade_out[:, None]
    return body


def _spectral_tilt(x: np.ndarray, high_db: float, low_db: float = 0.0) -> np.ndarray:
    """Smooth shelf EQ around 2.5 kHz (no scipy in the bundle)."""
    if abs(high_db) < 0.05 and abs(low_db) < 0.05:
        return x
    spec = np.fft.rfft(x, axis=0)
    freqs = np.fft.rfftfreq(x.shape[0], 1 / SAMPLE_RATE)[:, None]
    fc = 2500.0
    high_curve = 1.0 / (1.0 + (fc / np.maximum(freqs, 1.0)) ** 2)
    low_curve = 1.0 / (1.0 + (np.maximum(freqs, 1.0) / 120.0) ** 2)
    gain = (10 ** (high_db / 20)) ** high_curve * (10 ** (low_db / 20)) ** low_curve
    return np.fft.irfft(spec * gain, n=x.shape[0], axis=0)


def _widen(x: np.ndarray, width: float) -> np.ndarray:
    if abs(width - 1.0) < 0.02:
        return x
    mid = (x[:, 0] + x[:, 1]) / 2.0
    side = (x[:, 0] - x[:, 1]) / 2.0 * width
    return np.stack([mid + side, mid - side], axis=1)


def _chorus(x: np.ndarray, delay_ms: float, mix: float) -> np.ndarray:
    """One short delayed copy, panned opposite — a cheap widening/softening move."""
    if mix <= 0:
        return x
    delay = int(SAMPLE_RATE * delay_ms / 1000)
    if delay <= 0 or delay >= x.shape[0] // 2:
        return x
    out = x.copy()
    out[delay:, 0] += x[:-delay, 1] * mix
    out[delay:, 1] += x[:-delay, 0] * mix
    return out


def _variants(seed: int, repeats: int) -> list[dict]:
    """Arrangement moves per repeat: a small, key/tempo-safe alternating set."""
    rng = np.random.default_rng(seed & 0xFFFFFFFF)
    plan: list[dict] = []
    for index in range(repeats):
        if index == 0:
            plan.append({})
            continue
        bright = [1.0, 2.0, 0.5, 2.5, 1.5, 0.0, 2.0][(index - 1) % 7] + float(rng.uniform(-0.3, 0.3))
        if index % 3 == 0:
            bright -= 2.2  # a darker, breathing repeat so the loop does not feel static
        plan.append(
            {
                "bright_db": round(bright, 2),
                "low_db": round(1.0 if index % 2 else 0.0, 2),
                "width": round([1.0, 1.12, 1.22, 1.05, 1.3, 1.12, 1.2][(index - 1) % 7], 2),
                "chorus_ms": round([0.0, 14.0, 19.0, 0.0, 23.0, 16.0, 0.0][(index - 1) % 7], 1),
                "chorus_mix": round([0.0, 0.16, 0.22, 0.0, 0.26, 0.18, 0.0][(index - 1) % 7], 2),
                "gain_db": round([0.0, 0.6, -0.4, -1.8, 0.9, 0.2, 1.2][(index - 1) % 7], 2),
            }
        )
    return plan


def extend_take(
    core: np.ndarray,
    repeats: int,
    seed: int = 0,
    fade_ms: float = 140.0,
    target_samples: int | None = None,
    log=print,
) -> np.ndarray:
    """Repeat a short int16 [T, 2] take `repeats` times with musical variation.

    `target_samples` crops the result to an exact length (bar-aligned beds need it),
    after which the end→start crossfade is re-applied inside that length.
    """
    if core.ndim != 2 or core.shape[1] != 2:
        raise ValueError("core must be [samples, 2]")
    repeats = max(MIN_REPEATS, min(MAX_REPEATS, int(repeats)))
    fade = int(SAMPLE_RATE * fade_ms / 1000)

    base = crossfade_loop(core.astype(np.float64), fade)
    plan = _variants(seed, repeats)
    pieces: list[np.ndarray] = []
    for index in range(repeats):
        move = plan[index]
        segment = base
        if move:
            segment = _spectral_tilt(segment, move["bright_db"], move["low_db"])
            segment = _chorus(segment, move["chorus_ms"], move["chorus_mix"])
            segment = _widen(segment, move["width"])
        # Gentle intensity arc across the whole take (last repeat lifts slightly).
        arc = 1.0 + 0.06 * index / max(1, repeats - 1)
        gain = (10 ** (move.get("gain_db", 0.0) / 20)) * arc
        pieces.append(segment * gain)

    track = np.concatenate(pieces, axis=0)

    # The game loops the buffer: make its end meet its start. `crossfade_loop` shortens
    # the result by exactly `fade` samples, so a bar-aligned bed asks for
    # `target + fade` first and lands on the requested length to the sample.
    if target_samples and target_samples > 0:
        need = int(target_samples) + fade
        if track.shape[0] < need:
            reps = int(np.ceil(need / max(1, track.shape[0])))
            track = np.tile(track, (reps, 1))
        track = crossfade_loop(track[:need], fade)
    else:
        track = crossfade_loop(track, fade)

    # Level: match the core's RMS, but never clip.
    core_rms = float(np.sqrt(np.mean((core.astype(np.float64) / 32768.0) ** 2)) + 1e-9)
    track /= 32768.0
    out_rms = float(np.sqrt(np.mean(track ** 2)) + 1e-9)
    scale = core_rms / out_rms
    peak = float(np.max(np.abs(track))) * scale
    if peak > 0.95:
        scale *= 0.95 / peak
    track *= scale

    log(
        f"[extend] core {core.shape[0] / SAMPLE_RATE:.2f}s × {repeats} "
        f"→ {track.shape[0] / SAMPLE_RATE:.2f}s (fade {fade_ms:.0f}ms, seed {seed & 0xFFFF}"
        f"{f', target {target_samples}' if target_samples else ''})"
    )
    return np.round(np.clip(track, -1.0, 1.0) * 32767.0).astype(np.int16)
