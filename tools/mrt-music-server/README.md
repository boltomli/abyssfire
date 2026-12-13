# Abyssfire music server (sidecar)

Local HTTP service that generates background-music takes for the game. Implements
the runtime half of [mrt-toolkit docs/design.md](https://github.com/boltomli/mrt-toolkit/blob/main/docs/design.md) —
the game never bundles a model,
it only asks for a take and crossfades it in when it lands.

```
npm run music-server          # demo backend: instant local synth (no model)
npm run music-server:mrt      # real Magenta RealTime 2 takes via mrt-toolkit's venv
#   clone: https://github.com/boltomli/mrt-toolkit  (then set MRT_TOOLKIT / MRT_PYTHON)
```

Then open the game with the server address. Generation is **opt-in**: a build with
no `?mrt` parameter never talks to any server and simply plays the procedural score.

```
http://localhost:5173/abyssfire/?mrt                # use the local 127.0.0.1:8787
http://localhost:5173/abyssfire/?mrt=http://127.0.0.1:8787   # explicit
http://localhost:5173/abyssfire/?mrt=http://192.168.1.9:8787 # LAN Mac / other box
http://localhost:5173/abyssfire/                    # no generation (default)
http://localhost:5173/abyssfire/?mrt=off            # force off (overrides storage)
```

`?mrt=` is also persisted-compatible: the same value can be stored under the
`abyssfire_music_server` localStorage key.

## Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | liveness + backend + queue depth (the game probes this) |
| POST | `/generate` | `{ key, prompt, durationS }` → cached take or a queued job |
| GET | `/jobs/:id` | job status (`queued`/`running`/`ready`/`failed`) |
| GET | `/clips/:hash.wav` | the rendered take (48 kHz stereo PCM) |
| GET | `/status` | queue + cache snapshot |
| GET | `/` | small prompt → wav test page |

With the `ace` backend it also exposes the local ACE service:

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/ace/status` | is the `acemusic` program installed, is the service up |
| GET | `/ace/hardware` | the plan the service would pick for this machine |
| POST | `/ace/start` | start the service (the models load in the background) |
| POST | `/ace/stop` | stop it (releases the models) |
| POST | `/ace/download` | fetch the model weights (13 GB; never shipped) |

Takes are cached by `sha1(backend|model|duration|prompt)` in `cache/` with an
`index.json`, so a repeated state costs nothing.

## Backends

- **demo** (default) — deterministic additive synth (pad + bass + pluck, percussion
  when the prompt asks for it). Exists so the whole game path can be verified in
  seconds: state → prompt → take → decode → crossfade → HUD badge.
- **mrt** — real generation. `server.mjs` spawns `mrt_worker.py` once and keeps it
  warm (the 15 s model load is paid a single time). Configure with:

| env | default | meaning |
| --- | --- | --- |
| `MRT_TOOLKIT` | `<repo>/../mrt-toolkit` | [mrt-toolkit](https://github.com/boltomli/mrt-toolkit) checkout |
| `MRT_PYTHON` | `<toolkit>/.venv/Scripts/python.exe` | interpreter with `magenta-rt` |
| `MRT_MODEL` | `mrt2_small` | checkpoint name |
| `MRT_CACHE_DIR` | `./cache` | take cache |
| `PORT` / `HOST` | `8787` / `127.0.0.1` | bind address |

- **ace** — real generation with
  [ACE Music V1 Flash](https://github.com/boltomli/ACE-Music-V1-Flash) (branch
  `local/lan-entry`). The sidecar does not render anything itself: it asks the local
  ACE service for a song, follows its event stream, and caches the finished WAV.
  Configure with:

| env | default | meaning |
| --- | --- | --- |
| `ACE_URL` | `http://127.0.0.1:23765` | the ACE service (or its LAN entry) |
| `ACE_PASSWORD` | — | LAN entry password; the cookie is derived from it |
| `ACE_COOKIE` | — | LAN entry cookie token (wins over the password) |
| `ACE_INSECURE` | off | accept the LAN entry's self-signed certificate |
| `ACE_BUDGET_MS` | `170000` | wall-clock budget for one complete take |

  Run it with `npm run music-server:ace` (or `--ace`). When the budget runs out the song is
  stopped and the partial render is kept, so one complete generation stays under
  three minutes; streaming through the same service is unlimited (it does not go
  through this sidecar). See `docs/generated-bgm.md` §11.

  When `ACE_URL` points at **this machine**, the sidecar also manages the service
  itself (`ACE_AUTOSTART`, default on for a local address): it finds the
  `acemusic` program, starts it, waits for `readiness=ready` and remembers the
  port in use (23765, or the next free one up to 23784). The orchestration lives in
  `tools/ace-music-beds/aceService.mjs`; the built-in desktop form is described in
  `docs/plans/2026-12-13-ace-builtin.md`.

## Reality check

CPU generation runs at RTF ≈ 6.5 ([design.md §8](https://github.com/boltomli/mrt-toolkit/blob/main/docs/design.md)): a 20 s take
costs ≈ 130 s of compute. That is why the game keeps playing its procedural score
until the take arrives, then crossfades — “氛围随进展平滑演化”, not a per-key track
switch. On Apple Silicon MRT2 can stream in realtime; this sidecar is the portable
form.

Generation runs in its own process, so `Pause()`/`Resume()` can be added later
without touching the game (design §6.2). Nothing here needs admin rights, a GPU,
or WSL.
