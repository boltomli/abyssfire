#!/usr/bin/env python
"""Feasibility bench for bundling Magenta RealTime 2 into the desktop game.

Answers the three questions that decide the Tauri sidecar design, on *this*
machine, with the real ONNX graphs:

  1. How fast is one 25 Hz frame (temporal_step + 12 × depth_step) and the
     SpectroStream decoder, on CPU and on DirectML?
  2. What does int8 / fp16 do to the weights (size) and to the generated codes
     (drift vs fp32 from an identical cache state)?
  3. What is the minimum shippable payload if we drop MusicCoCa and ship
     precomputed style tokens for the prompt library?

Not a parity harness: inputs are synthetic. It measures cost and quantization
damage, which is what the packaging decision needs.

Usage:
    .venv/Scripts/python.exe bench.py                 # CPU, fp32 + int8 + fp16
    .venv/Scripts/python.exe bench.py --providers dml # add DirectML runs
    .venv/Scripts/python.exe bench.py --frames 50 --threads 4
"""

from __future__ import annotations

import argparse
import json
import time
from pathlib import Path

import numpy as np
import onnxruntime as ort

HERE = Path(__file__).resolve().parent
MODELS = HERE / "models"
LLM = MODELS / "mrt2_small" / "onnx"
CODEC = MODELS / "spectrostream" / "decoder.onnx"

FRAME_HZ = 25
LEVELS = 12
WINDOW = 41


# ── graph helpers ────────────────────────────────────────────────────────────


def session(path: Path, provider: str, threads: int | None) -> ort.InferenceSession:
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    if threads:
        so.intra_op_num_threads = threads
        so.inter_op_num_threads = 1
    providers = {
        "cpu": ["CPUExecutionProvider"],
        "dml": ["DmlExecutionProvider", "CPUExecutionProvider"],
    }[provider]
    return ort.InferenceSession(str(path), so, providers=providers)


def zeros(shape, dtype=np.float32):
    return np.zeros(shape, dtype=dtype)


def temporal_inputs(sess, caches: dict[str, np.ndarray] | None):
    feeds = {
        "prev_codes": zeros((1, LEVELS), np.int64),
        "enc_out": zeros((1, 1, 256)),
        "cache_pos": np.array([0], dtype=np.int64),
    }
    for spec in sess.get_inputs():
        if spec.name.startswith("past_"):
            feeds[spec.name] = caches[spec.name] if caches and spec.name in caches else zeros((1, WINDOW, 8, 128))
    return feeds


def depth_inputs(sess, depth_in, level: int, caches: dict[str, np.ndarray] | None):
    feeds = {
        "depth_in": depth_in,
        "level": np.array([level], dtype=np.int64),
    }
    for spec in sess.get_inputs():
        if spec.name.startswith("past_"):
            feeds[spec.name] = caches[spec.name] if caches and spec.name in caches else zeros((1, 12, 6, 128))
    return feeds


def run_frame(enc_out, temporal, depth, embed, t_cache, d_caches):
    """One 40 ms frame: temporal step, then 12 depth steps + embedding lookups."""
    t_out = temporal.run(None, temporal_inputs(temporal, t_cache))
    names = [o.name for o in temporal.get_outputs()]
    t_cache = {n: v for n, v in zip(names, t_out) if n.startswith("present_")}
    # Ring buffers arrive as present_*; feed them back as past_* (same shapes).
    t_cache = {n.replace("present_", "past_"): v for n, v in t_cache.items()}

    depth_in = t_out[names.index("temporal_out")]
    codes = np.zeros((1, LEVELS), np.int64)
    if d_caches is None:
        d_caches = [None] * LEVELS
    next_caches = []
    for level in range(LEVELS):
        logits = depth.run(None, depth_inputs(depth, depth_in, level, d_caches[level]))
        d_names = [o.name for o in depth.get_outputs()]
        step_cache = {n.replace("present_", "past_"): v for n, v in zip(d_names, logits) if n.startswith("present_")}
        next_caches.append(step_cache)
        top = logits[0][0, -1]
        codes[0, level] = int(np.argmax(top))
        depth_in = embed.run(None, {"token": np.array([codes[0, level]], dtype=np.int64)})[0]
    return codes, t_cache, next_caches


# ── measurements ─────────────────────────────────────────────────────────────


def bench_llm(provider: str, frames: int, threads: int | None, label: str, temporal_path: Path, depth_path: Path) -> dict:
    t0 = time.perf_counter()
    root = temporal_path.parent
    encoder = session(root / "encoder.onnx", provider, threads)
    temporal = session(temporal_path, provider, threads)
    depth = session(depth_path, provider, threads)
    embed = session(root / "embed.onnx", provider, threads)
    load_s = time.perf_counter() - t0

    cond = zeros((1, 1, 144), np.int64)
    enc_out = encoder.run(None, {"cond": cond})[0]

    # Warm-up (first run pays graph optimisation / kernel selection).
    t_cache = None
    d_caches = None
    for _ in range(2):
        codes, t_cache, d_caches = run_frame(enc_out, temporal, depth, embed, t_cache, d_caches)

    started = time.perf_counter()
    all_codes = []
    for _ in range(frames):
        codes, t_cache, d_caches = run_frame(enc_out, temporal, depth, embed, t_cache, d_caches)
        all_codes.append(codes.copy())
    elapsed = time.perf_counter() - started

    per_frame_ms = elapsed / frames * 1000
    audio_s = frames / FRAME_HZ
    return {
        "label": label,
        "provider": provider,
        "threads": threads,
        "load_s": round(load_s, 2),
        "frames": frames,
        "audio_s": round(audio_s, 2),
        "per_frame_ms": round(per_frame_ms, 1),
        "rtf": round(elapsed / audio_s, 2),
        "codes": all_codes,
        "runners": (encoder, temporal, depth, embed),
    }


def bench_decoder(provider: str, threads: int | None, frames: int) -> dict:
    sess = session(CODEC, provider, threads)
    codes = np.random.randint(0, 1023, size=(1, frames, LEVELS)).astype(np.int32)
    sess.run(None, {"codes": codes})  # warm-up
    t0 = time.perf_counter()
    wav = sess.run(None, {"codes": codes})[0]
    elapsed = time.perf_counter() - t0
    # Output is [B, T, 2].
    samples = wav.shape[1] if wav.ndim == 3 else wav.shape[0]
    audio_s = samples / 48000
    rms = float(np.sqrt(np.mean(wav.astype(np.float64) ** 2)))
    return {
        "provider": provider,
        "frames": frames,
        "audio_s": round(audio_s, 2),
        "decode_ms": round(elapsed * 1000, 1),
        "rtf": round(elapsed / audio_s, 2),
        "rms": round(rms, 4),
        "peak": round(float(np.max(np.abs(wav))), 3),
    }


def code_match(a: list[np.ndarray], b: list[np.ndarray]) -> float:
    total = matched = 0
    for x, y in zip(a, b):
        total += x.size
        matched += int((x == y).sum())
    return round(matched / total, 4) if total else 0.0


# ── quantisation ─────────────────────────────────────────────────────────────


def quantize_int8(src: Path, dst: Path) -> int:
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(
        model_input=str(src),
        model_output=str(dst),
        weight_type=QuantType.QInt8,
        op_types_to_quantize=["MatMul", "Gemm"],
        extra_options={"WeightSymmetric": True, "ActivationSymmetric": False},
    )
    return dst.stat().st_size


def convert_fp16(src: Path, dst: Path) -> int:
    import onnx
    from onnxconverter_common import float16

    model = onnx.load(str(src))
    converted = float16.convert_float_to_float16(model, keep_io_types=True)
    onnx.save(converted, str(dst))
    return dst.stat().st_size


def variant_path(variant: str, name: str) -> Path:
    """fp16 uses the upstream onnx_fp16/ export; fp32/int8 live in onnx/."""
    if variant == "fp16":
        official = LLM.parent / "onnx_fp16" / name
        if official.exists():
            return official
        return LLM / name.replace(".onnx", ".fp16.onnx")
    if variant == "int8":
        return LLM / name.replace(".onnx", ".int8.onnx")
    return LLM / name


def rss_mb() -> float:
    """Working set of this process (the sidecar's RAM cost)."""
    try:
        import ctypes
        from ctypes import wintypes

        class PMC(ctypes.Structure):
            _fields_ = [
                ("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t),
            ]

        counters = PMC()
        counters.cb = ctypes.sizeof(PMC)
        ctypes.windll.psapi.GetProcessMemoryInfo(
            ctypes.windll.kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb)
        return round(counters.WorkingSetSize / 2**20, 0)
    except Exception:
        return -1.0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--frames", type=int, default=25, help="frames to time (25 = 1 s of audio)")
    parser.add_argument("--threads", type=int, default=None, help="intra-op threads (default: ORT decides)")
    parser.add_argument("--providers", default="cpu", help="comma list: cpu,dml")
    parser.add_argument("--variants", default="fp32,int8,fp16", help="comma list of weight variants")
    parser.add_argument("--no-quantize", action="store_true", help="reuse existing quantized files")
    parser.add_argument("--skip-decode", action="store_true", help="skip the SpectroStream decoder")
    args = parser.parse_args()

    providers = [p.strip() for p in args.providers.split(",") if p.strip()]
    variants = [v.strip() for v in args.variants.split(",") if v.strip()]

    # Build the size/quantization variants once.
    built: dict[str, Path] = {"fp32": LLM / "temporal_step.onnx"}
    sizes = {"fp32": {"temporal_step": built["fp32"].stat().st_size, "depth_step": (LLM / "depth_step.onnx").stat().st_size}}
    if "fp16" in variants:
        # Prefer the upstream fp16 export (validated); fall back to a local convert.
        fp16_dir = LLM.parent / "onnx_fp16"
        if not fp16_dir.exists() and not args.no_quantize:
            fp16_dir = LLM
            convert_fp16(LLM / "temporal_step.onnx", LLM / "temporal_step.fp16.onnx")
            convert_fp16(LLM / "depth_step.onnx", LLM / "depth_step.fp16.onnx")
        sizes["fp16"] = {
            "temporal_step": (variant_path("fp16", "temporal_step.onnx")).stat().st_size,
            "depth_step": (variant_path("fp16", "depth_step.onnx")).stat().st_size,
        }
    if "int8" in variants:
        if not args.no_quantize or not (LLM / "temporal_step.int8.onnx").exists():
            quantize_int8(LLM / "temporal_step.onnx", LLM / "temporal_step.int8.onnx")
            quantize_int8(LLM / "depth_step.onnx", LLM / "depth_step.int8.onnx")
        sizes["int8"] = {
            "temporal_step": (LLM / "temporal_step.int8.onnx").stat().st_size,
            "depth_step": (LLM / "depth_step.int8.onnx").stat().st_size,
        }

    report: dict = {"sizes_mb": {k: {n: round(v / 1e6, 1) for n, v in d.items()} for k, d in sizes.items()}, "runs": [], "decode": []}

    baseline_codes = None
    for provider in providers:
        for variant in variants:
            label = f"{provider}/{variant}"
            temporal_path = variant_path(variant, "temporal_step.onnx")
            depth_path = variant_path(variant, "depth_step.onnx")

            result = bench_llm(provider, args.frames, args.threads, label, temporal_path, depth_path)
            codes = result.pop("codes")
            result.pop("runners")
            if baseline_codes is None:
                baseline_codes = codes
                result["code_match_vs_fp32"] = 1.0
            else:
                result["code_match_vs_fp32"] = code_match(baseline_codes, codes)
            report["runs"].append(result)
            print(f"[llm] {label:>12}  {result['per_frame_ms']:.1f} ms/frame  RTF {result['rtf']:.2f}"
                  f"  codes match {result['code_match_vs_fp32'] * 100:.1f}%")

    for provider in ([] if args.skip_decode else providers):
        decoded = bench_decoder(provider, args.threads, max(25, args.frames))
        report["decode"].append(decoded)
        print(f"[dec] {provider:>6}  {decoded['decode_ms']:.0f} ms for {decoded['audio_s']:.2f} s"
              f"  RTF {decoded['rtf']:.2f}  rms {decoded['rms']}")

    report["rss_mb"] = rss_mb()
    out = HERE / "bench-report.json"
    out.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nreport → {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
