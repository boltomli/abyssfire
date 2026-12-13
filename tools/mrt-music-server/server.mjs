#!/usr/bin/env node
/**
 * Music server (sidecar) for Abyssfire's generated background music.
 *
 * Implements the runtime half of mrt-toolkit/docs/design.md §4.3
 * (https://github.com/boltomli/mrt-toolkit) — a tiny HTTP
 * contract the browser game talks to, so the game itself never bundles a model:
 *
 *   GET  /health          → { ok, backend, model, queue, cache }
 *   POST /generate        → { status:'ready', url } | { status:'queued', jobId }
 *   GET  /jobs/:id        → { status:'queued'|'running'|'ready'|'failed', url?, progressS?, error? }
 *   GET  /clips/:file.wav → audio/wav (immutable cached take)
 *   GET  /status          → queue + cache snapshot (human debugging)
 *   GET  /                → small test page (prompt → wav) for verifying the backend
 *
 * Backends
 *   demo (default)  deterministic local synth: instant, no model. Lets the whole
 *                   game loop (state → prompt → take → crossfade → HUD badge) be
 *                   exercised without a 230 MB checkpoint.
 *   mrt             real Magenta RealTime 2 generation through mrt-toolkit's venv
 *                   (git clone https://github.com/boltomli/mrt-toolkit).
 *                   A warm JSONL worker (mrt_worker.py) is kept alive so the 15 s
 *                   model load is paid once instead of per clip.
 *   ace             real ACE Music V1 Flash generation through the local ACE
 *                   service (https://github.com/boltomli/ACE-Music-V1-Flash).
 *                   The take is rendered by the service itself; this sidecar only
 *                   translates the contract and caches the result. A take that
 *                   would run past the budget is stopped and the partial render
 *                   is kept, so one complete generation stays under three minutes.
 *
 * CPU reality (mrt-toolkit/docs/design.md §8): RTF ≈ 6.5, so a 20 s take costs
 * ≈ 130 s of compute. The game keeps playing the procedural score until the take
 * lands and then crossfades — this is form D (“pre-generated + background take
 * over”), not true realtime streaming.
 *
 * Run:      node tools/mrt-music-server/server.mjs       (demo backend)
 * Real MRT: node tools/mrt-music-server/server.mjs --mrt (or MRT_BACKEND=mrt)
 * Options:  PORT, HOST, MRT_MODEL, MRT_TOOLKIT, MRT_PYTHON, MRT_CACHE_DIR
 */

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import {
  DEFAULT_ACE_URL,
  DEFAULT_BUDGET_MS,
  renderTake,
  resolveAceConfig,
} from '../ace-music-beds/aceClient.mjs';
import { AceService } from '../ace-music-beds/aceService.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const PORT = Number(process.env.PORT ?? 8787);
const HOST = process.env.HOST ?? '127.0.0.1';
const CLI_MRT = process.argv.includes('--mrt');
const CLI_ACE = process.argv.includes('--ace');
const BACKEND_ARG = (process.env.MUSIC_BACKEND ?? process.env.MRT_BACKEND ?? 'demo').toLowerCase();
const BACKEND = CLI_ACE || BACKEND_ARG === 'ace'
  ? 'ace'
  : CLI_MRT || BACKEND_ARG === 'mrt'
    ? 'mrt'
    : 'demo';
const MODEL = BACKEND === 'ace' ? 'ace-music-v1-flash' : process.env.MRT_MODEL ?? 'mrt2_small';

// ACE Music V1 Flash (https://github.com/boltomli/ACE-Music-V1-Flash).
// The branch local/lan-entry fronts the service with a password cookie and TLS,
// so both are configurable here.
const ACE_URL = process.env.ACE_URL ?? DEFAULT_ACE_URL;
const ACE_PASSWORD = process.env.ACE_PASSWORD ?? '';
const ACE_COOKIE = process.env.ACE_COOKIE ?? '';
const ACE_INSECURE = /^(1|true|yes)$/i.test(process.env.ACE_INSECURE ?? '');
/** Wall-clock budget for one complete take; the partial render is kept. */
const ACE_BUDGET_MS = Number(process.env.ACE_BUDGET_MS ?? DEFAULT_BUDGET_MS);
/** The service we manage ourselves (a LAN or public address is somebody else's). */
const ACE_URL_IS_LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(ACE_URL);
/** Start the local service on demand when a take is asked for. */
const ACE_AUTOSTART = process.env.ACE_AUTOSTART === undefined
  ? ACE_URL_IS_LOCAL
  : /^(1|true|yes)$/i.test(process.env.ACE_AUTOSTART);
/** How long to wait for the service to come up (the first start prepares the runtime and loads the models). */
const ACE_START_TIMEOUT_MS = Number(process.env.ACE_START_TIMEOUT_MS ?? 1_800_000);
const CACHE_DIR = resolve(process.env.MRT_CACHE_DIR ?? join(HERE, 'cache'));
const TOOLKIT_DIR = resolve(process.env.MRT_TOOLKIT ?? join(HERE, '..', '..', '..', 'mrt-toolkit'));
const PYTHON = process.env.MRT_PYTHON
  ?? join(TOOLKIT_DIR, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');

const MIN_SECONDS = 3;
const MAX_SECONDS = 120;
/** Queue ceiling: the state being played + the state being predicted (design §4.3). */
const MAX_QUEUED = 2;

/** ----- cache ----------------------------------------------------------------- */

/** hash → { file, prompt, durationS, backend, model, createdAt } */
const cache = new Map();
let cacheDirty = false;

async function loadCache() {
  await mkdir(CACHE_DIR, { recursive: true });
  try {
    const raw = JSON.parse(await readFile(join(CACHE_DIR, 'index.json'), 'utf8'));
    for (const [hash, entry] of Object.entries(raw.clips ?? {})) cache.set(hash, entry);
    console.log(`[cache] ${cache.size} take(s) from ${CACHE_DIR}`);
  } catch {
    console.log(`[cache] starting empty in ${CACHE_DIR}`);
  }
}

async function saveCache() {
  if (!cacheDirty) return;
  cacheDirty = false;
  const clips = Object.fromEntries(cache);
  await writeFile(join(CACHE_DIR, 'index.json'), JSON.stringify({ version: 1, clips }, null, 2)).catch(() => undefined);
}

function hashFor(prompt, durationS, model) {
  return createHash('sha1').update(`${BACKEND}|${model}|${durationS.toFixed(1)}|${prompt}`).digest('hex').slice(0, 16);
}

/** ----- jobs ------------------------------------------------------------------ */

let jobSeq = 0;
const jobs = new Map();
/** Waiting job ids (FIFO). */
const queue = [];
let running = null;

function newJob({ prompt, durationS, key }) {
  const id = `job_${++jobSeq}`;
  const job = {
    id,
    key: key ?? null,
    prompt,
    durationS,
    status: 'queued',
    url: null,
    backend: BACKEND,
    error: null,
    progressS: 0,
    createdAt: Date.now(),
  };
  jobs.set(id, job);
  // Old takes for other states are superseded (design §4.3: cancel stale jobs).
  for (const queuedId of [...queue]) {
    const queued = jobs.get(queuedId);
    if (queued && queued.key !== key) {
      queued.status = 'failed';
      queued.error = 'superseded';
      queue.splice(queue.indexOf(queuedId), 1);
    }
  }
  while (queue.length >= MAX_QUEUED) {
    const droppedId = queue.shift();
    const dropped = jobs.get(droppedId);
    if (dropped && dropped.status === 'queued') {
      dropped.status = 'failed';
      dropped.error = 'superseded';
    }
  }
  queue.push(id);
  pump();
  return job;
}

function pump() {
  if (running || queue.length === 0) return;
  const id = queue.shift();
  const job = jobs.get(id);
  if (!job || job.status !== 'queued') { pump(); return; }
  running = job;
  job.status = 'running';
  void generate(job)
    .then((result) => {
      job.status = 'ready';
      job.url = `/clips/${result.file}`;
      job.backend = result.backend;
      job.progressS = job.durationS;
      cache.set(result.hash, {
        file: result.file,
        prompt: job.prompt,
        durationS: job.durationS,
        backend: result.backend,
        model: MODEL,
        createdAt: Date.now(),
      });
      cacheDirty = true;
      void saveCache();
      console.log(`[gen] ready ${result.file} (${job.prompt.slice(0, 48)}…)`);
    })
    .catch((error) => {
      job.status = 'failed';
      job.error = String(error?.message ?? error);
      console.error(`[gen] failed: ${job.error}`);
    })
    .finally(() => {
      running = null;
      // Keep a small history so /jobs/:id keeps answering for a while.
      if (jobs.size > 64) {
        for (const [id2, old] of jobs) {
          if (old.status !== 'queued' && old.status !== 'running' && jobs.size > 64) jobs.delete(id2);
        }
      }
      pump();
    });
}

async function generate(job) {
  const hash = hashFor(job.prompt, job.durationS, MODEL);
  const file = `${hash}.wav`;
  const out = join(CACHE_DIR, file);

  if (BACKEND === 'mrt') {
    const result = await generateWithWorker({ prompt: job.prompt, durationS: job.durationS, out });
    return { file, hash, backend: result.backend ?? MODEL };
  }

  if (BACKEND === 'ace') {
    const result = await generateWithAce({ prompt: job.prompt, durationS: job.durationS, out, job, hash });
    return { file, hash, backend: result.backend };
  }

  await writeDemoWav(out, job.prompt, job.durationS);
  return { file, hash, backend: 'demo-synth' };
}

/** ----- demo backend: deterministic local synthesis ---------------------------- */

function xorshift(seed) {
  let x = seed || 0x9e3779b9;
  return () => {
    x ^= (x << 13) & 0xffffffff;
    x ^= x >>> 17;
    x ^= (x << 5) & 0xffffffff;
    return (x >>> 0) / 0xffffffff;
  };
}

const SCALES = {
  minor: [0, 2, 3, 5, 7, 8, 10],
  major: [0, 2, 4, 5, 7, 9, 11],
  phrygianDominant: [0, 1, 4, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
};

const midiHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/**
 * A small "generated-sounding" pad + bass + pluck bed. Not a model: it exists so
 * the integration can be verified end to end without waiting minutes per take.
 */
async function writeDemoWav(out, prompt, durationS) {
  const sampleRate = 48000;
  const frames = Math.max(1, Math.round(durationS * sampleRate));
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);

  const text = prompt.toLowerCase();
  const seed = [...text].reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rng = xorshift(seed);
  const dark = /abyss|dark|brood|crypt|dissonant|horror/.test(text);
  const battle = /percussion|battle|drums|tense|combat/.test(text);
  const bright = /pastoral|warm|flute|triumph|bright|sunny/.test(text);
  const exotic = /oud|desert|phrygian|caravan|exotic/.test(text);

  const mode = exotic ? SCALES.phrygianDominant : dark ? SCALES.harmonicMinor : bright ? SCALES.major : SCALES.minor;
  const root = (exotic ? 52 : dark ? 45 : bright ? 55 : 50) + (rng() < 0.5 ? 0 : 2) - 1;
  const tempo = battle ? 104 : dark ? 62 : bright ? 88 : 72;
  const beat = 60 / tempo;
  const bar = beat * 4;
  const progression = dark ? [0, 5, 3, 4] : bright ? [0, 4, 5, 3] : [0, 5, 2, 6];

  const degreeHz = (deg) => midiHz(root + mode[((deg % 7) + 7) % 7] + 12 * Math.floor(deg / 7));

  const addSine = (startSec, lenSec, hz, amp, attack, release, pan) => {
    const start = Math.floor(startSec * sampleRate);
    const len = Math.floor(lenSec * sampleRate);
    const gl = Math.cos((pan + 1) * Math.PI / 4) * amp;
    const gr = Math.sin((pan + 1) * Math.PI / 4) * amp;
    const attackN = Math.max(1, attack * sampleRate);
    const releaseN = Math.max(1, release * sampleRate);
    for (let i = 0; i < len; i++) {
      const idx = start + i;
      if (idx >= frames) break;
      const env = Math.min(1, i / attackN) * Math.min(1, (len - i) / releaseN);
      const value = Math.sin((2 * Math.PI * hz * i) / sampleRate) * env;
      left[idx] += value * gl;
      right[idx] += value * gr;
    }
  };

  // Chord bed, one chord per bar, plus a soft bass pluck on the downbeat.
  for (let t = 0; t < durationS; t += bar) {
    const chordIndex = Math.floor(t / bar) % progression.length;
    const rootDeg = progression[chordIndex];
    const tones = [rootDeg, rootDeg + 2, rootDeg + 4];
    for (const deg of tones) {
      const hz = degreeHz(deg);
      addSine(t, Math.min(bar * 1.02, durationS - t), hz, dark ? 0.06 : 0.075, 0.35, 0.6, (rng() - 0.5) * 0.7);
      addSine(t, Math.min(bar * 1.02, durationS - t), hz * 1.003, dark ? 0.04 : 0.05, 0.5, 0.8, (rng() - 0.5) * 0.7);
    }
    addSine(t, Math.min(beatsLen(beat), durationS - t), degreeHz(rootDeg) / 2, 0.12, 0.01, beat * 1.6, 0);

    // Plucked arpeggio across the bar.
    const steps = battle ? 8 : 4;
    for (let s = 0; s < steps; s++) {
      const at = t + (s * bar) / steps;
      if (at >= durationS) break;
      const deg = rootDeg + [0, 2, 4, 2, 4, 6, 4, 2][s % 8];
      const amp = dark ? 0.05 : 0.065;
      addSine(at, Math.min(1.1, durationS - at), degreeHz(deg) * 2, amp, 0.006, 0.9, (rng() - 0.5) * 1.2);
    }
  }

  // Battle percussion: a soft kick on beats and a brushed hat on the offbeats.
  if (battle) {
    for (let t = 0; t < durationS; t += beat / 2) {
      const onBeat = Math.abs((t / beat) % 1) < 0.01;
      const start = Math.floor(t * sampleRate);
      const len = Math.floor((onBeat ? 0.16 : 0.05) * sampleRate);
      for (let i = 0; i < len; i++) {
        const idx = start + i;
        if (idx >= frames) break;
        const env = Math.exp(-(i / sampleRate) * (onBeat ? 22 : 70));
        const value = onBeat
          ? Math.sin((2 * Math.PI * (70 - 40 * (i / len)) * i) / sampleRate) * env * 0.22
          : (rng() * 2 - 1) * env * 0.05;
        left[idx] += value;
        right[idx] += value;
      }
    }
  }

  // Normalise to ≈ −16 dBFS RMS with a 0.9 peak ceiling (loop-safe, no clipping).
  let sumSq = 0;
  for (let i = 0; i < frames; i++) sumSq += left[i] * left[i] + right[i] * right[i];
  const rms = Math.sqrt(sumSq / (frames * 2)) || 1;
  const gain = 0.16 / rms;
  const buffer = Buffer.alloc(44 + frames * 4);
  writeWavHeader(buffer, frames, sampleRate);
  for (let i = 0; i < frames; i++) {
    buffer.writeInt16LE(toInt16(left[i] * gain), 44 + i * 4);
    buffer.writeInt16LE(toInt16(right[i] * gain), 46 + i * 4);
  }
  await writeFile(out, buffer);
}

function beatsLen(beat) {
  return beat * 1.8;
}

function toInt16(v) {
  const clamped = Math.max(-1, Math.min(1, v));
  return Math.round(clamped * 32767);
}

function writeWavHeader(buffer, frames, sampleRate) {
  const dataBytes = frames * 4;
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);          // PCM
  buffer.writeUInt16LE(2, 22);          // stereo
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);          // block align
  buffer.writeUInt16LE(16, 34);         // bits
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataBytes, 40);
}

/** ----- ace backend: the local ACE Music V1 Flash service ------------------------ */

/** Client per address: the service moves to the next free port when 23765 is taken. */
const aceConnections = new Map();

/** The address the service actually answers on, once it is known. */
let aceLiveAddress = null;

/**
 * The local ACE service: where the program is, whether it answers, and how to
 * start it (the built-in form, docs/plans/2026-12-13-ace-builtin.md).
 */
const aceService = new AceService({
  binary: process.env.ACEMUSIC_BIN ?? null,
  url: ACE_URL,
  password: ACE_PASSWORD,
  cookie: ACE_COOKIE,
  insecure: ACE_INSECURE,
});

function aceClient(address = ACE_URL) {
  const key = address ?? '';
  if (!aceConnections.has(key)) {
    aceConnections.set(key, resolveAceConfig({
      url: address,
      password: ACE_PASSWORD,
      cookie: ACE_COOKIE,
      insecure: ACE_INSECURE,
    }));
  }
  return aceConnections.get(key);
}

/** A stable seed per take, so even a cache miss reproduces the same music. */
function seedFor(hash) {
  return parseInt(hash.slice(0, 8), 16) % 2147483647;
}

/**
 * Renders one take with ACE and caches the WAV.
 *
 * The ACE service renders faster than it plays, so a take is normally ready in
 * seconds. The budget is the safety net: when it runs out the song is stopped
 * and the partial render is kept, which keeps one *complete* generation under
 * three minutes on any machine. (Streaming through the same service has no
 * limit — that path does not go through this sidecar.)
 */
async function generateWithAce({ prompt, durationS, out, job, hash }) {
  const address = await ensureAceService();
  if (!address) throw new Error('the ACE service is not available');
  const take = await renderTake(aceClient(address), {
    caption: prompt,
    durationS,
    seed: seedFor(hash),
    budgetMs: ACE_BUDGET_MS,
    onProgress: (progress) => { job.progressS = progress.seconds; },
  });
  await writeFile(out, take.wav);
  if (take.truncated) {
    console.warn(
      `[ace] budget of ${(ACE_BUDGET_MS / 1000).toFixed(0)}s reached — kept the partial take (`
      + `${take.seconds.toFixed(1)}s of audio)`,
    );
  }
  return { backend: 'ace-music-v1-flash' };
}

/**
 * Makes sure the service answers before a take is asked for.
 *
 * When the sidecar manages a local service it starts it once (the models load
 * in the background); a LAN or public address is somebody else's service, so
 * it is never started from here.
 */
let aceStartPromise = null;

async function ensureAceService() {
  if (aceLiveAddress) return aceLiveAddress;
  if (!aceStartPromise) {
    aceStartPromise = (async () => {
      const probe = await aceService.probe(aceService.config.base);
      if (probe.reachable) {
        aceLiveAddress = aceService.config.base;
        return aceLiveAddress;
      }
      if (!ACE_AUTOSTART) {
        console.warn('[ace] no service at ' + aceService.config.base + ' (auto-start off)');
        return null;
      }
      console.log('[ace] starting the local service...');
      const result = await aceService.start({ timeoutMs: ACE_START_TIMEOUT_MS });
      console.log(result.started
        ? '[ace] service ready at ' + result.address
        : '[ace] could not start the service: ' + (result.error ?? 'unknown'));
      if (!result.started) return null;
      aceLiveAddress = result.address;
      return aceLiveAddress;
    })().finally(() => {
      aceStartPromise = null;
    });
  }
  return aceStartPromise;
}

/** ----- mrt backend: warm JSONL worker ---------------------------------------- */

let worker = null;
let workerReady = null;
const workerPending = [];

function spawnWorker() {
  if (worker) return workerReady;
  const script = join(HERE, 'mrt_worker.py');
  console.log(`[mrt] spawning ${PYTHON} ${script} (model ${MODEL})`);
  const proc = spawn(PYTHON, [script, '--toolkit', TOOLKIT_DIR, '--model', MODEL], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PYTHONUNBUFFERED: '1' },
  });
  worker = proc;

  workerReady = new Promise((resolveReady, rejectReady) => {
    let buffer = '';
    let settled = false;
    const settle = (fn) => (value) => { if (settled) return; settled = true; fn(value); };

    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          console.log(`[mrt] ${line}`);
          continue;
        }
        if (message.type === 'ready') {
          console.log(`[mrt] model ready (${message.model}) in ${message.loadS}s`);
          settle(resolveReady)(message);
          continue;
        }
        const pending = workerPending.shift();
        if (!pending) continue;
        if (message.type === 'error') pending.reject(new Error(message.error ?? 'mrt error'));
        else pending.resolve(message);
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => process.stderr.write(`[mrt] ${chunk}`));

    proc.on('exit', (code) => {
      console.error(`[mrt] worker exited (${code})`);
      worker = null;
      const error = new Error(`mrt worker exited (${code})`);
      settle(rejectReady)(error);
      while (workerPending.length) workerPending.shift().reject(error);
    });
  }).catch((error) => {
    worker = null;
    throw error;
  });

  return workerReady;
}

async function generateWithWorker({ prompt, durationS, out }) {
  await spawnWorker();
  return new Promise((resolveJob, rejectJob) => {
    const timeoutMs = (durationS * 30 + 300) * 1000;
    const timer = setTimeout(() => rejectJob(new Error('mrt job timed out')), timeoutMs);
    workerPending.push({
      resolve: (message) => { clearTimeout(timer); resolveJob(message); },
      reject: (error) => { clearTimeout(timer); rejectJob(error); },
    });
    worker.stdin.write(`${JSON.stringify({ prompt, durationS, out })}\n`);
  });
}

/** ----- HTTP ------------------------------------------------------------------ */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type',
  // Chrome's Private Network Access preflight (public page → 127.0.0.1).
  'Access-Control-Allow-Private-Network': 'true',
  'Access-Control-Max-Age': '600',
};

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    ...CORS,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1 << 20) throw new Error('body too large');
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function jobView(job) {
  return {
    jobId: job.id,
    status: job.status,
    url: job.url,
    backend: job.backend,
    model: MODEL,
    prompt: job.prompt,
    durationS: job.durationS,
    progressS: job.progressS,
    error: job.error,
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }

  try {
    if (req.method === 'GET' && url.pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        backend: BACKEND,
        model: BACKEND === 'demo' ? 'demo-synth' : MODEL,
        queue: queue.length + (running ? 1 : 0),
        cache: cache.size,
        ...(BACKEND === 'ace'
          ? { ace: { url: ACE_URL, budgetMs: ACE_BUDGET_MS, autostart: ACE_AUTOSTART } }
          : {}),
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/status') {
      sendJson(res, 200, {
        backend: BACKEND,
        model: MODEL,
        toolkit: BACKEND === 'mrt' ? TOOLKIT_DIR : null,
        cacheDir: CACHE_DIR,
        cache: cache.size,
        ace: BACKEND === 'ace'
          ? { url: ACE_URL, budgetMs: ACE_BUDGET_MS, autostart: ACE_AUTOSTART, ...(await aceService.status()) }
          : null,
        running: running ? jobView(running) : null,
        queued: queue.map((id) => jobView(jobs.get(id))).filter(Boolean),
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/generate') {
      const body = await readBody(req);
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
      if (!prompt) { sendJson(res, 400, { error: 'prompt required' }); return; }
      const requested = Number(body.durationS ?? 20);
      const durationS = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, Number.isFinite(requested) ? requested : 20));
      const key = typeof body.key === 'string' ? body.key : prompt;

      const hash = hashFor(prompt, durationS, MODEL);
      const cached = cache.get(hash);
      if (cached) {
        sendJson(res, 200, {
          status: 'ready',
          url: `/clips/${cached.file}`,
          backend: cached.backend,
          model: MODEL,
          cached: true,
        });
        return;
      }

      const existing = [...jobs.values()].find(
        (job) => job.key === key && (job.status === 'queued' || job.status === 'running'),
      );
      if (existing) {
        sendJson(res, 200, { status: 'queued', jobId: existing.id, backend: BACKEND, model: MODEL });
        return;
      }

      const job = newJob({ prompt, durationS, key });
      sendJson(res, 200, { status: 'queued', jobId: job.id, backend: BACKEND, model: MODEL });
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/jobs/')) {
      const id = decodeURIComponent(url.pathname.slice('/jobs/'.length));
      const job = jobs.get(id);
      if (!job) { sendJson(res, 404, { status: 'failed', error: 'unknown job' }); return; }
      sendJson(res, 200, jobView(job));
      return;
    }

    // --- the local ACE service (the built-in form) -------------------------------

    if (req.method === 'GET' && url.pathname === '/ace/status') {
      sendJson(res, 200, await aceService.status());
      return;
    }

    if (req.method === 'GET' && url.pathname === '/ace/hardware') {
      sendJson(res, 200, await aceService.hardware());
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ace/start') {
      sendJson(res, 200, await aceService.start({ timeoutMs: ACE_START_TIMEOUT_MS }));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ace/stop') {
      sendJson(res, 200, await aceService.stop());
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ace/download') {
      sendJson(res, 200, await aceService.download());
      return;
    }

    if (req.method === 'GET' && url.pathname.startsWith('/clips/')) {
      const name = decodeURIComponent(url.pathname.slice('/clips/'.length));
      if (!/^[a-f0-9]{16}\.wav$/.test(name)) { sendJson(res, 400, { error: 'bad clip name' }); return; }
      const path = join(CACHE_DIR, name);
      const info = await import('node:fs/promises').then((fs) => fs.stat(path)).catch(() => null);
      if (!info) { sendJson(res, 404, { error: 'missing clip' }); return; }
      res.writeHead(200, {
        ...CORS,
        'content-type': 'audio/wav',
        'content-length': String(info.size),
        'cache-control': 'no-store',
      });
      createReadStream(path).pipe(res);
      return;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const html = TEST_PAGE.replace('__BACKEND__', BACKEND)
        .replace('__MODEL__', BACKEND === 'demo' ? 'demo-synth' : MODEL);
      res.writeHead(200, { ...CORS, 'content-type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }

    sendJson(res, 404, { error: 'not found' });
  } catch (error) {
    sendJson(res, 500, { error: String(error?.message ?? error) });
  }
});

const TEST_PAGE = `<!doctype html>
<meta charset="utf-8">
<title>Abyssfire music server</title>
<style>
  body { background:#141116; color:#e0d8cc; font:14px/1.5 system-ui, sans-serif; margin:0; padding:32px; }
  h1 { font:600 18px/1.3 serif; color:#f0dcae; margin:0 0 4px; }
  p.hint { color:#9a8f80; margin:0 0 20px; }
  input { width:min(560px, 100%); padding:8px 10px; background:#0c0b0e; color:#f0dcae;
          border:1px solid #4f4940; border-radius:5px; }
  button { padding:8px 14px; background:#2a1f16; color:#ffd98a; border:1px solid #d4a54a;
           border-radius:5px; cursor:pointer; }
  button[disabled] { opacity:.45; cursor:default; }
  #log { white-space:pre-wrap; color:#9a8f80; margin-top:16px; }
  audio { margin-top:16px; display:block; }
</style>
<h1>Abyssfire · music server</h1>
<p class="hint">backend <b>__BACKEND__</b> · model <b>__MODEL__</b> — this page only exercises the sidecar,
the game reaches the same endpoints.</p>
<form id="f">
  <input id="p" value="calm ambient forest, sparse piano, mysterious night air, exploration, no drums, spacious arrangement" size="60">
  <button id="go">Generate</button>
</form>
<div id="log">room tone…</div>
<audio id="a" controls hidden></audio>
<script>
const f = document.getElementById('f'), p = document.getElementById('p'), go = document.getElementById('go');
const log = document.getElementById('log'), audio = document.getElementById('a');
f.addEventListener('submit', async (e) => {
  e.preventDefault();
  go.disabled = true;
  log.textContent = 'requesting…';
  const started = performance.now();
  try {
    const r = await fetch('/generate', { method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ prompt: p.value, durationS: 20 }) });
    const j = await r.json();
    let url = j.url;
    if (!url) {
      for (;;) {
        await new Promise((ok) => setTimeout(ok, 800));
        const s = await (await fetch('/jobs/' + j.jobId)).json();
        log.textContent = 'job ' + j.jobId + ' · ' + s.status + ' (' + ((performance.now()-started)/1000).toFixed(1) + 's)';
        if (s.status === 'ready') { url = s.url; break; }
        if (s.status === 'failed') throw new Error(s.error || 'failed');
      }
    }
    audio.src = url; audio.hidden = false; audio.play().catch(() => {});
    log.textContent = 'ready in ' + ((performance.now()-started)/1000).toFixed(1) + 's · ' + url;
  } catch (err) {
    log.textContent = 'error: ' + err.message;
  } finally {
    go.disabled = false;
  }
});
</script>`;

await loadCache();
server.listen(PORT, HOST, () => {
  console.log(`[music-server] http://${HOST}:${PORT} — backend ${BACKEND}${BACKEND === 'demo' ? '' : ` (${MODEL})`}`);
  if (BACKEND === 'mrt') console.log(`[music-server] toolkit ${TOOLKIT_DIR}`);
  if (BACKEND === 'ace') {
    console.log(`[music-server] ace service ${ACE_URL}${ACE_INSECURE ? ' (self-signed certificate allowed)' : ''}`);
    console.log(`[music-server] budget ${(ACE_BUDGET_MS / 1000).toFixed(0)}s per complete take`);
  }
  console.log('[music-server] game override: ?mrt=http://127.0.0.1:%d  (or ?mrt=off)', PORT);
});

function shutdown() {
  console.log('\n[music-server] shutting down');
  if (worker) worker.kill();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
