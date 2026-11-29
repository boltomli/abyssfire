# Generated BGM beds — provenance

Every clip in this folder was generated locally on the development machine with
**Magenta RealTime 2** (`mrt2_small`, 230M) — text-conditioned music generation by
Google DeepMind — and then musically extended into a 60 s, bar-aligned loop.

- Upstream model: <https://huggingface.co/google/magenta-realtime-2>
  (code Apache-2.0, weights CC-BY-4.0; attribution: Google LLC / Google DeepMind)
- Runtime this project uses: the ONNX export <https://huggingface.co/blanchon/magenta-realtime-2-onnx>
- Local pipeline / packaging: `tools/mrt-desktop-embed/` (see its README)
- Design notes and measurements: `docs/generated-bgm.md`

Do not hand-edit the `.ogg` files: `tools/mrt-desktop-embed/prepare_beds.py` regenerates
them together with `manifest.json` (beat map: bpm, bars, loop points). Short core +
4–8 varied repeats means a 60 s bed costs ~40 s of CPU time, so the pack is
reproducible from a clone with the weights present.

Per-clip prompts are recorded in `manifest.json` (`prompt`, `bpm`, `bars`, `backend`).
