#!/usr/bin/env python
"""ONNX pipeline for Magenta RealTime 2 `mrt2_small` — text prompt → 48 kHz stereo WAV.

Runs entirely on onnxruntime (CPU), no JAX/Torch at runtime:

    prompt ─lookup→ 12 style tokens ─encoder→ cond embedding
           ─temporal_step (25 Hz, 48-tensor windowed KV cache)→ depth_step ×12 → codes
           ─spectrostream/decoder.onnx→ 48 kHz stereo

Two details are easy to get wrong and are pinned here against the upstream
`magenta_rt` implementation (Apache-2.0) rather than guessed:

* **Conditioning layout** — `magenta_rt.config` lists the model's input configs as
  MUSICCOCA (12) + PIANOROLL_WITH_ONSETS (128) + DRUM_PIANOROLL (1) +
  CFG_CONDITIONING_MUSICCOCA_NOTES (2) + CFG_CONDITIONING_DRUMS (1) = the 144 int64
  `cond` vector the ONNX `encoder` graph takes, terminated by the sampled token
  order `NUM_RESERVED_TOKENS + 1` (`magenta_rt.jax.system._build_conditioning`).
  Unused channels stay `-1` (masked); CFG scales are binned by `discretize_cfg`.
* **Sampling** — the ONNX graphs stop at the logits; the host has to do what
  `magenta_rt.jax.depthformer._sample_from_logits` does: soft-cap the logits
  (`tanh(x/30)*30`), mask every token outside level L's band
  `[6 + L*1024, 6 + (L+1)*1024)` to -`inf`, then top-k + temperature sample.
  Without the mask the argmax happily lands in another level's band and the audio
  is noise.
* **Token → codebook ids** — level L's code is `(token - 6) % 1024`
  (`magenta_rt.jax.system.convert_from_unique_codes`); that 12-wide code matrix is
  what the SpectroStream decoder takes.

Style tokens come from `style-tokens.json` (precomputed once with MusicCoCa, see
`prepare_style_tokens.py`) so the 550 MB text/audio encoders never ship.
"""

from __future__ import annotations

import json
import time
import wave
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import onnxruntime as ort

from musical_extend import LOOP_FADE_SECONDS, core_frames_for, extend_take, plan_take

HERE = Path(__file__).resolve().parent

# Upstream constants (magenta_rt.config / jax.system).
NUM_RESERVED_TOKENS = 6
TOKEN_OFFSET = NUM_RESERVED_TOKENS + 1  # +1 for the dropout token
CODEBOOK = 1024
LEVELS = 12
FRAME_HZ = 25
WINDOW = 41
SAMPLE_RATE = 48000
SAMPLES_PER_FRAME = SAMPLE_RATE // FRAME_HZ  # 1920

# Conditioning slots, in `model.input_configs` order.
COND_STYLE = 12
COND_NOTES = 128
COND_DRUMS = 1
COND_CFG_STYLE_NOTES = 2
COND_CFG_DRUMS = 1
COND_LEN = COND_STYLE + COND_NOTES + COND_DRUMS + COND_CFG_STYLE_NOTES + COND_CFG_DRUMS  # 144

# The game's cfg scales (mrt-toolkit `CFG_SCALES`).
CFG = {"musiccoca": 3.0, "notes": 0.1, "drums": 1.0}


def discretize_cfg(value: float, step: float, max_bin: int) -> int:
    """magenta_rt.jax.system.discretize_cfg — bin a CFG scale into a token."""
    clamped = max(-1.0, min(7.0, value))
    return max(0, min(max_bin, int(round((clamped - (-1.0)) / step))))


def build_cond(style_tokens: list[int]) -> np.ndarray:
    """Assemble the 144-wide conditioning vector (see module docstring)."""
    return build_cond_for_scales(style_tokens, CFG)


def build_cond_for_scales(style_tokens: list[int], cfg: dict[str, float]) -> np.ndarray:
    cond: list[int] = []
    cond.extend(list(style_tokens)[:COND_STYLE] + [-1] * max(0, COND_STYLE - len(style_tokens)))
    cond.extend([-1] * COND_NOTES)          # no MIDI piano-roll conditioning
    cond.extend([-1] * COND_DRUMS)          # no drum piano-roll conditioning
    cond.append(discretize_cfg(cfg.get("musiccoca", 3.0), 0.2, 40))
    cond.append(discretize_cfg(cfg.get("notes", 0.1), 0.2, 40))
    cond.append(discretize_cfg(cfg.get("drums", 1.0), 1.0, 8))
    assert len(cond) == COND_LEN, len(cond)
    return np.array(cond, dtype=np.int64) + TOKEN_OFFSET


@dataclass
class Take:
    """One rendered clip plus the numbers we want in the log / report."""

    samples: np.ndarray  # int16, shape [T, 2]
    frames: int
    seconds: float
    generate_s: float
    decode_s: float
    code_range_ok: bool
    core_seconds: float = 0.0
    repeats: int = 1

    @property
    def rtf(self) -> float:
        return round((self.generate_s + self.decode_s) / self.seconds, 2) if self.seconds else 0.0

    def write(self, path: Path) -> Path:
        path.parent.mkdir(parents=True, exist_ok=True)
        with wave.open(str(path), "wb") as fh:
            fh.setnchannels(2)
            fh.setsampwidth(2)
            fh.setframerate(SAMPLE_RATE)
            fh.writeframes(self.samples.astype(np.int16).tobytes())
        return path


class Mrt2OnnxPipeline:
    """Streaming `mrt2_small` on onnxruntime. One instance = one take generator."""

    def __init__(
        self,
        model_dir: Path | str = HERE / "models",
        style_tokens_path: Path | str = HERE / "style-tokens.json",
        threads: int = 4,
        variant: str = "fp16",
        log=print,
    ) -> None:
        self.model_dir = Path(model_dir)
        self.log = log
        so = ort.SessionOptions()
        so.intra_op_num_threads = threads
        so.inter_op_num_threads = 1
        so.log_severity_level = 3  # warnings only
        providers = ["CPUExecutionProvider"]

        llm_dir = self.model_dir / "mrt2_small" / (
            "onnx_fp16" if (self.model_dir / "mrt2_small" / "onnx_fp16").exists() and variant == "fp16" else "onnx"
        )
        started = time.perf_counter()
        self.encoder = ort.InferenceSession(str(llm_dir / "encoder.onnx"), so, providers=providers)
        self.temporal = ort.InferenceSession(str(llm_dir / "temporal_step.onnx"), so, providers=providers)
        self.depth = ort.InferenceSession(str(llm_dir / "depth_step.onnx"), so, providers=providers)
        self.embed = ort.InferenceSession(str(llm_dir / "embed.onnx"), so, providers=providers)
        self.decoder = ort.InferenceSession(
            str(self.model_dir / "spectrostream" / "decoder.onnx"), so, providers=providers
        )
        self.load_s = round(time.perf_counter() - started, 2)

        self._temporal_inputs = [i.name for i in self.temporal.get_inputs()]
        self._temporal_outputs = [o.name for o in self.temporal.get_outputs()]
        self._depth_inputs = [i.name for i in self.depth.get_inputs()]
        self._depth_outputs = [o.name for o in self.depth.get_outputs()]

        self.style_tokens: dict[str, list[int]] = json.loads(
            Path(style_tokens_path).read_text(encoding="utf-8")
        )["prompts"] if Path(style_tokens_path).exists() else {}
        self.default_style = next(iter(self.style_tokens.values()), [0] * COND_STYLE)
        self.log(
            f"[onnx] loaded mrt2_small ({'fp16' if 'onnx_fp16' in str(llm_dir) else 'fp32'}) "
            f"in {self.load_s}s · {len(self.style_tokens)} style prompts"
        )

    # ------------------------------------------------------------------ public

    def generate(
        self,
        prompt: str,
        seconds: float = 20.0,
        temperature: float = 1.3,
        top_k: int = 40,
        seed: int | None = None,
        extend: bool = True,
        target_seconds: float | None = None,
    ) -> Take:
        style = self.style_tokens.get(prompt)
        if style is None:
            style = self.default_style
            self.log(f"[onnx] prompt not in style-tokens.json, using default style: {prompt[:48]}…")
        return self.generate_from_style(style, seconds, temperature, top_k, seed, extend, target_seconds)

    def generate_from_style(
        self,
        style_tokens: list[int],
        seconds: float = 20.0,
        temperature: float = 1.3,
        top_k: int = 40,
        seed: int | None = None,
        extend: bool = True,
        target_seconds: float | None = None,
    ) -> Take:
        # CPU RTF ≈ 5: render a few musical bars and fill the rest with varied
        # repeats instead of asking the model for the whole duration.
        core_seconds, repeats = plan_take(seconds) if extend else (float(seconds), 1)
        # Render a core that lands on the requested total after the loop fades.
        frames = core_frames_for(seconds, repeats) if repeats > 1 else max(1, int(round(core_seconds * FRAME_HZ)))
        rng = np.random.default_rng(seed)
        cond = build_cond(style_tokens)
        enc_out = self.encoder.run(None, {"cond": cond.reshape(1, 1, -1)})[0]

        # Windowed KV caches for the temporal transformer (48 tensors) and for the
        # depth transformer (4 tensors); all zeros = empty history.
        t_cache: dict[str, np.ndarray] = {}
        for name in self._temporal_inputs:
            if name.startswith("past_"):
                t_cache[name] = np.zeros((1, WINDOW, 8, 128), dtype=np.float32)
        d_cache: dict[str, np.ndarray] = {}
        for name in self._depth_inputs:
            if name.startswith("past_"):
                d_cache[name] = np.zeros((1, 12, 6, 128), dtype=np.float32)

        prev_codes = np.zeros((1, LEVELS), dtype=np.int64)
        codes = np.zeros((frames, LEVELS), dtype=np.int32)
        code_ok = True

        started = time.perf_counter()
        for frame in range(frames):
            feeds = {
                "prev_codes": prev_codes,
                "enc_out": enc_out,
                "cache_pos": np.array([frame], dtype=np.int64),
            }
            feeds.update(t_cache)
            outs = self.temporal.run(None, feeds)
            values = dict(zip(self._temporal_outputs, outs))
            t_cache = {k.replace("present_", "past_"): v for k, v in values.items() if k.startswith("present_")}

            depth_in = values["temporal_out"]
            for level in range(LEVELS):
                depth_feeds = {"depth_in": depth_in, "level": np.array([level], dtype=np.int64)}
                depth_feeds.update(d_cache)
                depth_outs = self.depth.run(None, depth_feeds)
                depth_values = dict(zip(self._depth_outputs, depth_outs))
                for key, value in depth_values.items():
                    if key.startswith("present_"):
                        d_cache[key.replace("present_", "past_")] = value

                logits = depth_values["logits"][0, -1].astype(np.float64)
                token = sample_token(logits, level, temperature, top_k, rng)
                low = NUM_RESERVED_TOKENS + level * CODEBOOK
                if not low <= token < low + CODEBOOK:
                    code_ok = False  # masked sampling should make this impossible
                prev_codes[0, level] = token
                codes[frame, level] = min(CODEBOOK - 1, max(0, token - low))
                depth_in = self.embed.run(None, {"token": np.array([token], dtype=np.int64)})[0]
        generate_s = time.perf_counter() - started

        t0 = time.perf_counter()
        wav = self.decoder.run(None, {"codes": codes.reshape(1, frames, LEVELS).astype(np.int32)})[0]
        decode_s = time.perf_counter() - t0

        # [B, T, 2] float32 → int16 (upstream applies a 0.5 gain before clipping).
        flat = np.clip(wav[0] * 0.5, -1.0, 1.0)
        core = np.round(flat * 32767.0).astype(np.int16)
        target_samples = int(round(target_seconds * SAMPLE_RATE)) if target_seconds else None
        samples = (
            extend_take(
                core, repeats, seed=seed or 0, fade_ms=LOOP_FADE_SECONDS * 1000,
                target_samples=target_samples, log=self.log,
            )
            if repeats > 1 else (core[:target_samples] if target_samples else core)
        )
        return Take(
            samples=samples,
            frames=frames,
            seconds=samples.shape[0] / SAMPLE_RATE,
            generate_s=round(generate_s, 2),
            decode_s=round(decode_s, 2),
            code_range_ok=code_ok,
            core_seconds=round(frames / FRAME_HZ, 2),
            repeats=repeats,
        )


SOFT_CAP = 30.0


def sample_token(
    logits: np.ndarray,
    level: int,
    temperature: float,
    top_k: int,
    rng: np.random.Generator,
) -> int:
    """Upstream depth sampling: soft-cap → valid-range mask → top-k → temperature.

    Mirrors `magenta_rt.jax.depthformer._sample_from_logits`; only level `level`'s
    codebook band is allowed to win.
    """
    logits = np.tanh(logits / SOFT_CAP) * SOFT_CAP
    low = NUM_RESERVED_TOKENS + level * CODEBOOK
    allowed = np.full(logits.shape[0], -np.inf)
    allowed[low:low + CODEBOOK] = 0.0
    logits = logits.astype(np.float64) + allowed

    if temperature <= 0:
        return int(np.argmax(logits))
    k = max(1, min(top_k, CODEBOOK))
    if k < logits.shape[0]:
        keep = np.argpartition(logits, -k)[-k:]
        masked = np.full_like(logits, -np.inf)
        masked[keep] = logits[keep]
        logits = masked
    scaled = logits / temperature
    scaled -= scaled.max()
    probs = np.exp(scaled)
    probs /= probs.sum()
    return int(rng.choice(logits.shape[0], p=probs))
