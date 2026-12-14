/**
 * Production smoke test for the generated-music feature.
 *
 * Serves the built `dist/`, runs the real local music sidecar (demo backend),
 * drives headless Chromium over CDP and checks the whole contract:
 *
 *   1. plain build            → boots, zero requests to the local music server,
 *                               zero console errors (procedural score only)
 *   2. build with `?mrt`      → health → generate → take fetched (200), no errors
 *
 * Run:  node tools/smoke-dist.mjs
 * Needs a Chromium/Edge binary: CHROME=/path/to/chrome node tools/smoke-dist.mjs
 */
import { createServer } from 'node:http';
import { readFile, stat, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DIST = join(HERE, '..', 'dist');
const CACHE = join(HERE, '.smoke-cache');
const CHROME = process.env.CHROME ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const WEB_PORT = 4173;
const MUSIC_PORT = 8787;
const DEVTOOLS_PORT = 9222;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Chromium on Windows leaves renderer children behind on SIGTERM — take the tree. */
function killTree(child) {
  if (!child || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  child.kill('SIGKILL');
}

// ── static server for dist ───────────────────────────────────────────────────
const web = createServer(async (req, res) => {
  const path = (req.url ?? '/').split('?')[0];
  const file = join(DIST, path === '/' ? 'index.html' : decodeURIComponent(path));
  const info = await stat(file).catch(() => null);
  if (!info || info.isDirectory()) { res.writeHead(404).end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' });
  res.end(await readFile(file));
});
await new Promise((ok) => web.listen(WEB_PORT, '127.0.0.1', ok));

// ── the real sidecar (demo backend, throwaway cache) ─────────────────────────
if (!process.env.SMOKE_MUSIC_EXE) await rm(CACHE, { recursive: true, force: true });
// SMOKE_MUSIC_EXE lets us smoke-test the packaged desktop sidecar instead of the
// node reference server (tools/mrt-desktop-embed/package.mjs output).
const packaged = process.env.SMOKE_MUSIC_EXE;
const sidecar = packaged
  ? spawn(packaged, [], {
    cwd: dirname(packaged),
    env: { ...process.env, PORT: String(MUSIC_PORT), HOST: '127.0.0.1', CACHE_DIR: '', THREADS: '4' },
    stdio: 'ignore',
  })
  : spawn(process.execPath, [join(HERE, 'mrt-music-server', 'server.mjs')], {
    env: { ...process.env, PORT: String(MUSIC_PORT), MRT_BACKEND: 'demo', MRT_CACHE_DIR: CACHE },
    stdio: 'ignore',
  });

let sidecarUp = false;
for (let i = 0; i < 40 && !sidecarUp; i++) {
  sidecarUp = await fetch(`http://127.0.0.1:${MUSIC_PORT}/health`).then((r) => r.ok).catch(() => false);
  if (!sidecarUp) await sleep(150);
}
if (!sidecarUp) {
  console.error('SMOKE FAIL: sidecar did not start');
  web.close(); killTree(sidecar);
  process.exit(1);
}

// ── headless Chromium via CDP ────────────────────────────────────────────────
const chrome = spawn(CHROME, [
  `--remote-debugging-port=${DEVTOOLS_PORT}`,
  '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
  '--autoplay-policy=no-user-gesture-required',
  `--user-data-dir=${join(HERE, '.smoke-profile')}`,
  'about:blank',
], { stdio: 'ignore' });

let targets = null;
for (let i = 0; i < 80 && !targets; i++) {
  targets = await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json/list`).then((r) => r.json()).catch(() => null);
  if (!targets) await sleep(250);
}
if (!targets) {
  console.error('SMOKE FAIL: devtools not reachable');
  web.close(); killTree(sidecar); killTree(chrome);
  process.exit(1);
}

const page = targets.find((t) => t.type === 'page') ?? targets[0];
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((ok) => ws.addEventListener('open', ok, { once: true }));

let messageId = 0;
const pending = new Map();
let requests = [];
let responses = [];
let consoleErrors = [];
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg.result ?? {}); pending.delete(msg.id); return; }
  if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
  if (msg.method === 'Network.responseReceived' && msg.params.response.url.includes(`:${MUSIC_PORT}`)) {
    responses.push({ url: msg.params.response.url, status: msg.params.response.status });
  }
  if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') consoleErrors.push(msg.params.entry.text);
  if (msg.method === 'Runtime.exceptionThrown') consoleErrors.push(msg.params.exceptionDetails.text);
});
const send = (method, params = {}) => new Promise((ok) => {
  const id = ++messageId;
  pending.set(id, ok);
  ws.send(JSON.stringify({ id, method, params }));
});

await send('Network.enable');
await send('Log.enable');
await send('Runtime.enable');
await send('Page.enable');

const BASE = `http://127.0.0.1:${WEB_PORT}/`;

async function visit(url, waitMs) {
  requests = [];
  responses = [];
  consoleErrors = [];
  await send('Page.navigate', { url });
  await sleep(waitMs);
  return {
    requests: [...requests],
    responses: [...responses],
    consoleErrors: [...consoleErrors],
  };
}

const plain = await visit(BASE, 9000);
// The ACE bed pack is the other shipped set of beds (?bgm=ace): the same
// offline clips, rendered with ACE Music v1 Flash.
const acePack = await visit(`${BASE}?bgm=ace`, 9000);
// The generated take lands when the sidecar finishes rendering: a couple of seconds
// for the demo backend, ~2 minutes for the packaged ONNX sidecar (20 s take, RTF ≈ 5).
const optIn = await visit(`${BASE}?mrt`, 14000);
const clipDeadline = Date.now() + Number(process.env.SMOKE_JOB_TIMEOUT_MS ?? 30_000);
while (!responses.some((r) => r.url.endsWith('.wav')) && Date.now() < clipDeadline) {
  await sleep(2000);
  optIn.requests = [...requests];
  optIn.responses = [...responses];
  optIn.consoleErrors = [...consoleErrors];
}

const aceBedRequests = (r) => r.requests.filter((u) => u.includes('/bgm_gen_ace/') && u.endsWith('.ogg'));

// One ACE bed, decoded the same way.
const aceBedUrl = aceBedRequests(acePack).find((u) => u.endsWith('menu_explore.ogg')) ?? aceBedRequests(acePack)[0];
const aceBed = aceBedUrl
  ? await send('Runtime.evaluate', {
    expression: `(async () => {
      const res = await fetch(${JSON.stringify(aceBedUrl)});
      const buf = await res.arrayBuffer();
      const bytes = buf.byteLength;
      const audio = await new AudioContext().decodeAudioData(buf);
      return JSON.stringify({ bytes, duration: audio.duration, channels: audio.numberOfChannels, rate: audio.sampleRate });
    })()`,
    awaitPromise: true,
    returnByValue: true,
  }).then((r) => (r.result?.value ? JSON.parse(r.result.value) : null))
  : null;

// Decode the take with the browser's real decoder — the same path the game uses.
// A synth/format bug would show up here as a decode failure.
const bedRequests = (r) => r.requests.filter((u) => u.includes('/bgm_gen/') && u.endsWith('.ogg'));

// The shipped bed pack is what a plain build plays: decode one with the page's own
// AudioContext (Opus in Ogg; Safari < 16 cannot decode it and the mp3 pack covers).
const shippedBedUrl = bedRequests(plain).find((u) => u.endsWith('menu_explore.ogg')) ?? bedRequests(plain)[0];
const shippedBed = shippedBedUrl
  ? await send('Runtime.evaluate', {
    expression: `(async () => {
      const res = await fetch(${JSON.stringify(shippedBedUrl)});
      const buf = await res.arrayBuffer();
      const bytes = buf.byteLength;
      const audio = await new AudioContext().decodeAudioData(buf);
      return JSON.stringify({ bytes, duration: audio.duration, channels: audio.numberOfChannels, rate: audio.sampleRate });
    })()`,
    awaitPromise: true,
    returnByValue: true,
  }).then((r) => (r.result?.value ? JSON.parse(r.result.value) : null))
  : null;

const clipUrl = optIn.responses.find((r) => r.url.endsWith('.wav') && r.status === 200)?.url;
let decoded = null;
if (clipUrl) {
  const evaluated = await send('Runtime.evaluate', {
    expression: `(async () => {
      const res = await fetch(${JSON.stringify(clipUrl)});
      const buf = await res.arrayBuffer();
      const bytes = buf.byteLength;
      const ctx = new AudioContext();
      // decodeAudioData detaches the buffer, so read byteLength first.
      const audio = await ctx.decodeAudioData(buf);
      return JSON.stringify({ duration: audio.duration, channels: audio.numberOfChannels, rate: audio.sampleRate, bytes });
    })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  decoded = evaluated.result?.value ? JSON.parse(evaluated.result.value) : null;
}

const status = await fetch(`http://127.0.0.1:${MUSIC_PORT}/status`).then((r) => r.json()).catch(() => null);

// Chromium re-parents its real browser process, so taskkill on the launcher can
// leave a headless page (and its audio) alive: ask the browser to close itself.
await send('Browser.close').catch(() => undefined);
ws.close();
await sleep(1500);
killTree(chrome);
web.close();
killTree(sidecar);
await sleep(600);
await rm(CACHE, { recursive: true, force: true });
await rm(join(HERE, '.smoke-profile'), { recursive: true, force: true }).catch(() => undefined);

const booted = (r) => r.requests.some((u) => /index-.*\.js/.test(u));
const local = (r) => r.requests.filter((u) => u.includes(`:${MUSIC_PORT}`));
const clipOk = optIn.responses.some((r) => r.url.endsWith('.wav') && r.status === 200);

const report = {
  plain: { booted: booted(plain), requestsToSidecar: local(plain), consoleErrors: plain.consoleErrors },
  optIn: {
    requestsToSidecar: local(optIn),
    responsesFromSidecar: optIn.responses,
    consoleErrors: optIn.consoleErrors,
    decodedTake: decoded,
    shippedBed: { url: shippedBedUrl, decoded: shippedBed },
  aceBed: { url: aceBedUrl, decoded: aceBed },
    server: status && { backend: status.backend, cache: status.cache },
  },
};
console.log(JSON.stringify(report, null, 2));

const checks = {
  'plain build boots': report.plain.booted,
  'plain build never contacts the sidecar': report.plain.requestsToSidecar.length === 0,
  'plain build has no console errors': report.plain.consoleErrors.length === 0,
  'plain build loads the shipped generated beds': bedRequests(plain).length > 0,
  'shipped bed decodes (48k stereo, ~60 s)': !!shippedBed
    && shippedBed.channels === 2 && shippedBed.rate === 48000 && shippedBed.duration > 30,
  '?bgm=ace loads the shipped ACE beds': aceBedRequests(acePack).length > 0,
  'ACE bed decodes (48k stereo, ~50 s)': !!aceBed
    && aceBed.channels === 2 && aceBed.rate === 48000 && aceBed.duration > 30,
  '?bgm=ace has no console errors': acePack.consoleErrors.length === 0,
  '?mrt probes /health': report.optIn.requestsToSidecar.some((u) => u.endsWith('/health')),
  '?mrt posts /generate': optIn.requests.some((u) => u.endsWith('/generate')),
  'generated take was fetched (200)': clipOk || (status?.cache ?? 0) > 0,
  'generated take decodes in the browser (48k stereo)': !!decoded
    && decoded.channels === 2 && decoded.rate === 48000 && decoded.duration > 1,
  '?mrt has no console errors': report.optIn.consoleErrors.length === 0,
};
console.table(checks);
const ok = Object.values(checks).every(Boolean);
console.log(ok ? 'SMOKE OK' : 'SMOKE FAIL');
process.exit(ok ? 0 : 1);
