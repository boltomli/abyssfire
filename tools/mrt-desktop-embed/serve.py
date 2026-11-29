#!/usr/bin/env python
"""Desktop music server for Abyssfire — ONNX Magenta RealTime 2 behind the same HTTP
contract as `tools/mrt-music-server/server.mjs`, so the game needs no changes.

    GET  /health          → { ok, backend:'onnx', model, queue, cache }
    POST /generate        → { status:'ready', url } | { status:'queued', jobId }
    GET  /jobs/:id        → { status, url?, progressS?, error? }
    GET  /clips/:hash.wav → audio/wav
    GET  /status          → queue + cache snapshot
    GET  /                → prompt → wav test page

Runs one inference worker thread (the model is not re-entrant), caches takes by
`sha1(prompt|model|duration)`, and answers CORS + Private Network Access preflights
so the browser build can talk to it on 127.0.0.1.

Configuration (env): PORT, HOST, THREADS, CACHE_DIR, MODELS_DIR, MODEL_VARIANT.
"""

from __future__ import annotations

import hashlib
import json
import os
import queue
import re
import sys
import threading
import time
import traceback
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
FROZEN = bool(getattr(sys, "frozen", False))
EXE_DIR = Path(sys.executable).resolve().parent if FROZEN else HERE

PORT = int(os.environ.get("PORT", "8787"))
HOST = os.environ.get("HOST", "127.0.0.1")
THREADS = int(os.environ.get("THREADS", "4"))
MODELS_DIR = Path(os.environ.get("MODELS_DIR", EXE_DIR / "models"))
STYLE_TOKENS = Path(os.environ.get("STYLE_TOKENS", EXE_DIR / "style-tokens.json"))
CACHE_DIR = Path(os.environ.get("CACHE_DIR", EXE_DIR / "cache"))
MODEL_NAME = "mrt2_small"
MIN_SECONDS, MAX_SECONDS = 3.0, 120.0
MAX_QUEUED = 2

CORS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Access-Control-Allow-Private-Network": "true",
    "Access-Control-Max-Age": "600",
}


def log(message: str) -> None:
    print(message, flush=True)


# ── cache ────────────────────────────────────────────────────────────────────

cache: dict[str, dict] = {}


def load_cache() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    try:
        raw = json.loads((CACHE_DIR / "index.json").read_text(encoding="utf-8"))
        cache.update(raw.get("clips", {}))
        log(f"[cache] {len(cache)} take(s) from {CACHE_DIR}")
    except FileNotFoundError:
        log(f"[cache] starting empty in {CACHE_DIR}")
    except Exception as exc:  # corrupted index: start clean rather than crash
        log(f"[cache] ignoring unreadable index ({exc})")


def save_cache() -> None:
    try:
        (CACHE_DIR / "index.json").write_text(
            json.dumps({"version": 1, "clips": cache}, indent=1), encoding="utf-8"
        )
    except Exception as exc:
        log(f"[cache] save failed: {exc}")


def hash_for(prompt: str, duration_s: float) -> str:
    return hashlib.sha1(f"onnx|{MODEL_NAME}|{duration_s:.1f}|{prompt}".encode("utf-8")).hexdigest()[:16]


# ── jobs ─────────────────────────────────────────────────────────────────────

job_seq = 0
jobs: dict[str, dict] = {}
pending: "queue.Queue[str]" = queue.Queue()
queued_ids: list[str] = []
running: dict | None = None
state_lock = threading.Lock()


def new_job(prompt: str, duration_s: float, key: str | None) -> dict:
    global job_seq
    with state_lock:
        job_seq += 1
        job = {
            "id": f"job_{job_seq}",
            "key": key or prompt,
            "prompt": prompt,
            "durationS": duration_s,
            "status": "queued",
            "url": None,
            "backend": "onnx",
            "progressS": 0.0,
            "error": None,
        }
        jobs[job["id"]] = job
        # Supersede queued takes for other states (design §4.3: queue limit 2).
        for other_id in list(queued_ids):
            other = jobs.get(other_id)
            if other and other["key"] != job["key"]:
                other["status"] = "failed"
                other["error"] = "superseded"
                queued_ids.remove(other_id)
        while len(queued_ids) >= MAX_QUEUED:
            dropped = jobs.get(queued_ids.pop(0))
            if dropped and dropped["status"] == "queued":
                dropped["status"] = "failed"
                dropped["error"] = "superseded"
        queued_ids.append(job["id"])
        pending.put(job["id"])
        return job


def job_view(job: dict) -> dict:
    return {
        "jobId": job["id"],
        "status": job["status"],
        "url": job["url"],
        "backend": job["backend"],
        "model": MODEL_NAME,
        "prompt": job["prompt"],
        "durationS": job["durationS"],
        "progressS": round(job["progressS"], 1),
        "error": job["error"],
    }


class PipelineHolder:
    """Lazily loads the ONNX graphs on the worker thread (first generate only)."""

    def __init__(self) -> None:
        self.pipeline = None

    def get(self):
        if self.pipeline is None:
            from pipeline import Mrt2OnnxPipeline

            self.pipeline = Mrt2OnnxPipeline(
                model_dir=MODELS_DIR, style_tokens_path=STYLE_TOKENS, threads=THREADS, log=log
            )
        return self.pipeline


holder = PipelineHolder()


def worker_loop() -> None:
    global running
    while True:
        job_id = pending.get()
        job = jobs.get(job_id)
        if not job or job["status"] != "queued":
            continue
        with state_lock:
            running = job
            job["status"] = "running"
        try:
            pipeline = holder.get()
            started = time.perf_counter()
            take = pipeline.generate(job["prompt"], seconds=job["durationS"], seed=0)
            path = CACHE_DIR / f"{hash_for(job['prompt'], job['durationS'])}.wav"
            take.write(path)
            job["progressS"] = take.seconds
            job["url"] = f"/clips/{path.name}"
            job["status"] = "ready"
            job["backend"] = "onnx-mrt2_small"
            with state_lock:
                cache[path.stem] = {
                    "file": path.name,
                    "prompt": job["prompt"],
                    "durationS": job["durationS"],
                    "backend": job["backend"],
                    "createdAt": int(time.time()),
                }
                save_cache()
            log(
                f"[gen] ready {path.name} in {time.perf_counter() - started:.0f}s "
                f"(rtf {take.rtf}, codes ok {take.code_range_ok}) · {job['prompt'][:44]}…"
            )
        except Exception:
            job["status"] = "failed"
            job["error"] = traceback.format_exc(limit=3).strip().splitlines()[-1]
            log(f"[gen] failed: {job['error']}")
        finally:
            with state_lock:
                running = None
            if len(jobs) > 64:
                for old_id in [i for i, j in jobs.items() if j["status"] in ("ready", "failed")][:-32]:
                    jobs.pop(old_id, None)


# ── HTTP ─────────────────────────────────────────────────────────────────────

TEST_PAGE = """<!doctype html>
<meta charset="utf-8"><title>Abyssfire ONNX music server</title>
<style>
 body { background:#141116; color:#e0d8cc; font:14px/1.5 system-ui; margin:0; padding:32px; }
 h1 { font:600 18px/1.3 serif; color:#f0dcae; margin:0 0 4px; }
 p { color:#9a8f80; margin:0 0 18px; }
 input { width:min(620px,100%); padding:8px 10px; background:#0c0b0e; color:#f0dcae;
         border:1px solid #4f4940; border-radius:5px; }
 button { padding:8px 14px; background:#2a1f16; color:#ffd98a; border:1px solid #d4a54a;
          border-radius:5px; cursor:pointer; }
 button[disabled] { opacity:.45; }
 #log { white-space:pre-wrap; color:#9a8f80; margin-top:16px; }
 audio { margin-top:16px; display:block; }
</style>
<h1>Abyssfire · ONNX Magenta RealTime 2</h1>
<p>local, offline, CPU · the game reaches the same endpoints</p>
<form id=f><input id=p size=70><button id=go>Generate</button></form>
<div id=log>idle…</div><audio id=a controls hidden></audio>
<script>
const f=document.getElementById('f'), p=document.getElementById('p'), go=document.getElementById('go');
const logEl=document.getElementById('log'), audio=document.getElementById('a');
f.addEventListener('submit', async (e) => {
  e.preventDefault(); go.disabled=true; logEl.textContent='queued…';
  const t0=performance.now();
  try {
    const r=await fetch('/generate',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({prompt:p.value,durationS:20})});
    const j=await r.json();
    let url=j.url;
    if(!url){ for(;;){ await new Promise(ok=>setTimeout(ok,1000));
      const s=await (await fetch('/jobs/'+j.jobId)).json();
      logEl.textContent='job '+j.jobId+' · '+s.status+' · '+((performance.now()-t0)/1000).toFixed(0)+'s';
      if(s.status==='ready'){ url=s.url; break; }
      if(s.status==='failed') throw new Error(s.error||'failed'); } }
    audio.src=url; audio.hidden=false; audio.play().catch(()=>{});
    logEl.textContent='ready in '+((performance.now()-t0)/1000).toFixed(0)+'s · '+url;
  } catch(err){ logEl.textContent='error: '+err.message; } finally { go.disabled=false; }
});
if (!p.value) p.value='warm pastoral fantasy, gentle strings, soft flute and harp, exploration, no drums, spacious arrangement, understated opening';
</script>"""


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:  # keep the console readable
        pass

    # -- helpers --

    def _send_json(self, status: int, payload: dict) -> None:
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        for key, value in CORS.items():
            self.send_header(key, value)
        self.send_header("content-type", "application/json; charset=utf-8")
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_bytes(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        for key, value in CORS.items():
            self.send_header(key, value)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.send_header("cache-control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _body(self) -> dict:
        length = int(self.headers.get("content-length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(min(length, 1 << 20))
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    # -- verbs --

    def do_OPTIONS(self) -> None:  # noqa: N802 (BaseHTTPRequestHandler API)
        self.send_response(204)
        for key, value in CORS.items():
            self.send_header(key, value)
        self.send_header("content-length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?")[0]
        if path == "/health":
            self._send_json(200, {
                "ok": True,
                "backend": "onnx",
                "model": MODEL_NAME,
                "queue": pending.qsize() + (1 if running else 0),
                "cache": len(cache),
            })
            return
        if path == "/status":
            self._send_json(200, {
                "backend": "onnx",
                "model": MODEL_NAME,
                "modelsDir": str(MODELS_DIR),
                "cacheDir": str(CACHE_DIR),
                "threads": THREADS,
                "loaded": holder.pipeline is not None,
                "cache": len(cache),
                "running": job_view(running) if running else None,
                "queued": [job_view(jobs[i]) for i in list(queued_ids) if i in jobs],
            })
            return
        if path.startswith("/jobs/"):
            job = jobs.get(path[len("/jobs/"):])
            if not job:
                self._send_json(404, {"status": "failed", "error": "unknown job"})
            else:
                self._send_json(200, job_view(job))
            return
        if path.startswith("/clips/"):
            name = path[len("/clips/"):]
            if not re.fullmatch(r"[0-9a-f]{16}\.wav", name):
                self._send_json(400, {"error": "bad clip name"})
                return
            file = CACHE_DIR / name
            if not file.exists():
                self._send_json(404, {"error": "missing clip"})
                return
            self._send_bytes(200, file.read_bytes(), "audio/wav")
            return
        if path == "/":
            self._send_bytes(200, TEST_PAGE.encode("utf-8"), "text/html; charset=utf-8")
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        if self.path.split("?")[0] != "/generate":
            self._send_json(404, {"error": "not found"})
            return
        body = self._body()
        prompt = str(body.get("prompt") or "").strip()
        if not prompt:
            self._send_json(400, {"error": "prompt required"})
            return
        try:
            duration_s = float(body.get("durationS") or 20)
        except (TypeError, ValueError):
            duration_s = 20.0
        duration_s = min(MAX_SECONDS, max(MIN_SECONDS, duration_s))
        key = str(body.get("key") or prompt)

        digest = hash_for(prompt, duration_s)
        cached = cache.get(digest)
        if cached and (CACHE_DIR / cached["file"]).exists():
            self._send_json(200, {
                "status": "ready",
                "url": f"/clips/{cached['file']}",
                "backend": cached["backend"],
                "model": MODEL_NAME,
                "cached": True,
            })
            return

        existing = next(
            (j for j in jobs.values() if j["key"] == key and j["status"] in ("queued", "running")), None
        )
        if existing:
            self._send_json(200, {"status": "queued", "jobId": existing["id"], "backend": "onnx", "model": MODEL_NAME})
            return

        job = new_job(prompt, duration_s, key)
        self._send_json(200, {"status": "queued", "jobId": job["id"], "backend": "onnx", "model": MODEL_NAME})


def main() -> int:
    if not MODELS_DIR.exists():
        log(f"[fatal] models not found at {MODELS_DIR} (set MODELS_DIR)")
        return 2
    if not STYLE_TOKENS.exists():
        log(f"[fatal] style tokens not found at {STYLE_TOKENS} (run prepare_style_tokens.py)")
        return 2

    load_cache()
    threading.Thread(target=worker_loop, daemon=True, name="onnx-worker").start()

    server = ThreadingHTTPServer((HOST, PORT), Handler)
    server.daemon_threads = True
    log(f"[music-server] http://{HOST}:{PORT} — onnx {MODEL_NAME} · {THREADS} threads · {MODELS_DIR}")
    log(f"[music-server] game override: ?mrt=http://127.0.0.1:{PORT}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log("\n[music-server] shutting down")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
