# Desktop-embedded Magenta RealTime 2 (offline sidecar)

**Status: working demo.** A packaged ONNX sidecar renders takes on CPU with no Python
on the player's machine, no GPU, no network, and speaks the same HTTP contract as
`tools/mrt-music-server`, so the game needed no code change.

| Command | What it does |
| --- | --- |
| `node tools/mrt-desktop-embed/package.mjs` | PyInstaller one-folder build + self-test → `.pkg/onnx-music-server/` (**813 MB**, gitignored) |
| `.pkg/onnx-music-server/onnx-music-server.exe` | standalone server on `127.0.0.1:8787` |
| `SMOKE_MUSIC_EXE=… npm run smoke:dist` | real built game + headless browser + this sidecar |
| `node tools/mrt-desktop-embed/list-prompts.ts` | every prompt the game can emit (input for style-token prep) |
| `prepare_beds.py` (`npm run music:beds`) | pre-produce the shipped pack: 14 bar-aligned ~60 s Ogg/Opus beds + beat manifest |
| `prepare_style_tokens.py --prompts …` | MusicCoCa → `style-tokens.json` (dev-time, JAX) |
| `.venv-cpu/Scripts/python.exe test_extend.py` | checks for the loop/variation filler |

## What ships and what it costs

| Piece | Size |
| --- | --- |
| `onnx-music-server.exe` + `_internal/` (PyInstaller, onnxruntime CPU) | ~120 MB |
| `models/mrt2_small/onnx_fp16/*` (538 MB) + `spectrostream/decoder.onnx` (152 MB) | 690 MB |
| `style-tokens.json` (108 precomputed prompts, replaces 550 MB MusicCoCa) | 27 KB |
| **Total packaged folder** | **813 MB** |

Runtime: model load ~4 s (lazy, first request), ~1.1 GB working set, 4 threads.

## Shipped bed pack (what the game plays by default)

`prepare_beds.py` renders one clip per **scene theme × music state** (7 × explore/combat =
14 clips) and writes them to `public/assets/audio/bgm_gen/` as Ogg/Opus with a
`manifest.json`:

* length snapped to **whole bars** at the theme's tempo (e.g. `emerald_plains` 21 bars
  @ 84 BPM = 60.007 s), so the buffer loops on a downbeat;
* `loopStart`/`loopEnd` = the exact rendered length, so the browser's Opus padding
  (≈6.5 ms) is skipped and the grid cannot drift;
* `bpm`, `beatsPerBar`, `bars`, `prompt`, `seed`, `decodedSamples` — the game loads them
  into `bgm_gen_{theme}_{state}` and loops on those points;
* ~1 MB per clip, **13 MB total**, ~40 s of CPU per clip (≈10 min for the pack).

`--manifest-only` re-derives the beat metadata from the plan + the encoded files without
touching the model (useful after editing tempi).

## Making it feel faster: short core + musical repeats

CPU generation is RTF ≈ 4–5 (LLM) + ~1 (decoder), so a straight 20 s take used to cost
~100 s. Instead the model only renders a **core of a few bars** and `musical_extend.py`
fills the requested duration with 4–8 repeats:

* equal-power crossfade of the core's tail into its head → no click at any splice;
* per-repeat arrangement moves that cannot go out of key or tempo: spectral tilt
  (opening up / backing off), mid-side width, a short chorus delay, small level moves,
  plus a gentle intensity arc across the whole take;
* the assembled track is crossfaded end→start as well, because the game loops it;
* deterministic per prompt+seed, so a cached take is reproducible.

Measured on this machine (20 s request → 5.1 s core × 4):

| | before | now |
| --- | --- | --- |
| wall clock for a 20 s take | ~100 s | **32 s** |
| effective RTF vs delivered audio | ~5 | **1.6** |
| delivered length | 20.0 s | 19.8 s |

`test_extend.py` asserts the arithmetic (length, 40 ms frame grid), the seam continuity
(normalised sample jump at the loop points), that repeats are not copies, level
consistency (±3 dB) and no clipping.

## Run it locally

```bash
cd tools/mrt-desktop-embed

# 1) weights (hf-mirror; huggingface.co is unreachable from this network)
BASE=https://hf-mirror.com/blanchon/magenta-realtime-2-onnx/resolve/main
for f in mrt2_small/onnx/{encoder,embed,depth_step,temporal_step}.onnx spectrostream/decoder.onnx; do
  mkdir -p "models/$(dirname $f)"; curl -C - -L -o "models/$f" "$BASE/$f"
done
for f in encoder embed depth_step temporal_step; do
  curl -C - -L -o "models/mrt2_small/onnx_fp16/$f.onnx" "$BASE/mrt2_small/onnx_fp16/$f.onnx"
done

# 2) style tokens (dev-time, needs mrt-toolkit's venv + JAX checkpoints)
node list-prompts.ts > .build/prompts.json
"$MRT_TOOLKIT/.venv/Scripts/python.exe" prepare_style_tokens.py --prompts .build/prompts.json

# 3) runtime + package + self-test
uv venv --python 3.12 .venv-cpu
uv pip install --python .venv-cpu/Scripts/python.exe onnxruntime numpy
node package.mjs                     # → .pkg/onnx-music-server (813 MB, gitignored)

# 4) play the real build against it
npm run build
SMOKE_MUSIC_EXE="$PWD/tools/mrt-desktop-embed/.pkg/onnx-music-server/onnx-music-server.exe"   SMOKE_JOB_TIMEOUT_MS=120000 npm run smoke:dist
```

## Tauri shell

`src-tauri/src/lib.rs` starts `resources/music-server/onnx-music-server[.exe]` if it is
present and sets `localStorage.abyssfire_music_server` so the webview picks it up; the
child is killed on exit (no orphan process left playing audio). Without the sidecar the
app behaves exactly as before.

```bash
node tools/mrt-desktop-embed/package.mjs
npm run tauri build -- --config src-tauri/tauri.sidecar.conf.json
```

`tauri.sidecar.conf.json` is an overlay, so a normal `npm run tauri build` (and `tauri dev`)
never depends on the model folder being present.

---



Answers, with measurements on this machine, whether the model can ship **inside the
game** (Tauri installer) instead of behind an optional local HTTP sidecar.

Model: `mrt2_small` (230M Depthformer + SpectroStream codec) via the community ONNX
export [`blanchon/magenta-realtime-2-onnx`](https://huggingface.co/blanchon/magenta-realtime-2-onnx)
(derived from `google/magenta-realtime-2`; weights CC-BY-4.0, upstream code Apache-2.0).
Upstream project docs: <https://github.com/boltomli/mrt-toolkit>.

> This directory only holds a test harness. Nothing here is part of the game build;
> `models/`, the venvs and `bench-report.json` are gitignored.

## Why ONNX and not the JAX sidecar

The JAX path needs Python + jaxlib (476 MB venv) and cannot be bundled into a web
build at all. The ONNX export runs on `onnxruntime` alone (CPU/CUDA/DirectML, or
`onnxruntime-web` in a browser), so the "pack the model into the game" route becomes
a single native runtime + weights.

## Measured (RTX 4060 Laptop 8 GB · 8C/16T x86-64 · ORT 1.24.4)

| Variant | Weights | Per 40 ms frame | RTF (LLM) | Codes vs fp32 |
| --- | --- | --- | --- | --- |
| fp32, CPU, all threads | 879 MB | 160–285 ms | **4.0–7.1** | baseline |
| fp32, CPU, 4 threads | 879 MB | 174 ms | 4.35 | baseline |
| fp16, CPU, 4 threads | 538 MB | 176 ms | 4.40 | **100 % identical** |
| int8 (dynamic, MatMul/Gemm), CPU, 4 threads | 323 MB | 237 ms | 5.92 | **0.3 % — unusable** |
| fp32/fp16 on DirectML | — | segfault | — | — |

SpectroStream decoder (fp32): **RTF 0.9–1.5** for 48 kHz stereo (≈ 2.9 s for 2 s of audio).

Working set with all graphs loaded (fp16 LLM + fp32 decoder): **≈ 1.1 GB**.

`RTF` here is compute seconds per second of audio; a 20 s take ≈ 20 × (4.4 + 1.5) ≈
**2 minutes on CPU**, which is exactly what the game's "procedural score keeps playing,
generated take crossfades in when it lands" design already tolerates.

### Read this before promising GPU

`onnxruntime-directml` 1.24.4 loads `temporal_step` / `depth_step` but **segfaults** on
the first `run()` on this machine (both fp32 and the upstream fp16 export), while the
small `encoder` graph runs fine on DML. So GPU is not proven; treat it as an optional
experiment (CUDA EP with `onnxruntime-gpu[cuda,cudnn]` is the next thing to try) and
ship **CPU-only**, which needs no driver requirements at all.

### Quantisation verdict (the "test first" part)

- **fp16: yes.** Sizes halve (879 → 538 MB), speed on CPU is identical, and the
  sampled codes are bit-identical to fp32 from the same cache state. It is a pure
  storage win.
- **int8 dynamic: no.** 1.8× faster and 3× smaller, but from an identical cache state
  only **0.3 %** of the 12 per-frame codes match fp32 — the autoregressive trajectory
  diverges immediately (consistent with the Core ML port's finding that 4/6/8-bit PTQ
  fails parity on this model). It would ship a *different* model; only consider it
  behind a listening test, never as the default.

## Shippable payload

| Piece | Size | Needed? |
| --- | --- | --- |
| `mrt2_small/onnx_fp16/{encoder,temporal_step,depth_step,embed}.onnx` | 538 MB | yes |
| `spectrostream/decoder.onnx` (fp32) | 152 MB | yes |
| MusicCoCa ONNX (`text_encoder`, `mapper`, `pretrained_vector_quantizer`, `spm.model`) | ≈ 550 MB | **no**, if style tokens are precomputed |
| precomputed style tokens for the prompt library (≈ 40 prompts × 12 tokens) | < 10 KB | yes |
| **Total** | **≈ 0.7 GB** | |

That last row is the useful trick: MusicCoCa only turns a prompt into 12 style tokens,
and this game's prompts come from a fixed vocabulary (zone × state × act × threat, see
`src/systems/audio/MusicPromptComposer.ts`). Precompute those tokens once on the dev
box, ship them as JSON, and 550 MB of text/audio encoders disappear. Free-text prompts
would need MusicCoCa back.

## Reproduce

```bash
cd tools/mrt-desktop-embed
# 1) weights (hf-mirror; huggingface.co is unreachable from this network)
BASE=https://hf-mirror.com/blanchon/magenta-realtime-2-onnx/resolve/main
for f in mrt2_small/onnx/{encoder,embed,depth_step,temporal_step}.onnx spectrostream/decoder.onnx; do
  mkdir -p "models/$(dirname $f)"; curl -C - -L -o "models/$f" "$BASE/$f"
done
for f in encoder embed depth_step temporal_step; do
  curl -C - -L -o "models/mrt2_small/onnx_fp16/$f.onnx" "$BASE/mrt2_small/onnx_fp16/$f.onnx"
done

# 2) runtime + bench (CPU)
uv venv --python 3.12 .venv-cpu
uv pip install --python .venv-cpu/Scripts/python.exe onnxruntime numpy onnx onnxconverter-common
.venv-cpu/Scripts/python.exe -u bench.py --frames 50 --threads 4 --providers cpu --variants fp32,fp16

# 3) int8 experiment (recreates the quantized graphs, ~1 min)
.venv-cpu/Scripts/python.exe -u bench.py --frames 25 --threads 4 --variants fp32,int8
```

`bench.py` prints per-frame ms, RTF, code-match vs fp32 and decoder RTF, and writes
`bench-report.json`.

## What this implies for the Tauri build

- Bundle an **ONNX Runtime sidecar** (Rust `ort` crate, or PyInstaller with
  `onnxruntime`), weights in the installer, `externalBin` + `resources` in
  `tauri.conf.json`. No Python/JAX, no driver requirements.
- Same HTTP contract as today's `tools/mrt-music-server` (health / generate / jobs /
  clips), so **the game code does not change** — the web build keeps `?mrt=` opt-in,
  the desktop build can point at `127.0.0.1` by default.
- Keep the KV caches inside the sidecar process (they are host-side arrays), drop the
  whole graph set when idle.
- Installer ≈ 0.7 GB, RAM ≈ 1.1 GB while loaded, a 20 s take ≈ 2 min on CPU; that is
  form A+D of the upstream design (`docs/design.md` §2) with zero runtime downloads.
