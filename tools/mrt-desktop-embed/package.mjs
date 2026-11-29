#!/usr/bin/env node
/**
 * Local packaging for the desktop (Tauri) sidecar — **build artifacts never enter the repo**.
 *
 * PyInstaller-free path for the game: a single folder with
 *   onnx-music-server(.exe) + _internal/ + models/ + style-tokens.json
 * which the Tauri bundle ships as resources and spawns on startup.
 *
 *   node tools/mrt-desktop-embed/package.mjs            # build + self-test
 *   node tools/mrt-desktop-embed/package.mjs --no-build # re-run the self-test only
 *
 * Everything lands in tools/mrt-desktop-embed/.pkg/ (gitignored), including a
 * throwaway cache dir. The script refuses to run if the ONNX weights or the style
 * token table are missing, so a fresh clone fails loudly instead of shipping a
 * broken installer.
 */
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '.pkg');
const NAME = 'onnx-music-server';
const OUT = join(PKG, NAME);
const PY = join(HERE, '.venv-cpu', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const PORT = 8799;

const args = new Set(process.argv.slice(2));
const noBuild = args.has('--no-build');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

async function run(cmd, cmdArgs, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, cmdArgs, { stdio: 'inherit', ...options });
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}`))));
    child.on('error', reject);
  });
}

function killTree(child) {
  if (!child || child.killed) return;
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    return;
  }
  child.kill('SIGKILL');
}

// ── preflight ────────────────────────────────────────────────────────────────
const required = [
  'models/mrt2_small/onnx_fp16/temporal_step.onnx',
  'models/mrt2_small/onnx_fp16/depth_step.onnx',
  'models/mrt2_small/onnx_fp16/encoder.onnx',
  'models/mrt2_small/onnx_fp16/embed.onnx',
  'models/spectrostream/decoder.onnx',
  'style-tokens.json',
];
const missing = required.filter((rel) => !existsSync(join(HERE, rel)));
if (missing.length) {
  fail(`missing inputs (models are never committed — see tools/mrt-desktop-embed/README.md):\n   ${missing.join('\n   ')}`);
}

// ── build ────────────────────────────────────────────────────────────────────
if (!noBuild) {
  if (!existsSync(PY)) fail(`no python venv at ${PY} — see README (uv venv .venv-cpu + onnxruntime)`);
  const hasPyInstaller = await run(PY, ['-c', 'import PyInstaller']).then(() => true).catch(() => false);
  if (!hasPyInstaller) {
    console.log('[pkg] installing pyinstaller into .venv-cpu');
    await run('uv', ['pip', 'install', '--python', PY, 'pyinstaller']);
  }

  await rm(join(HERE, 'build'), { recursive: true, force: true });
  await rm(join(HERE, `${NAME}.spec`), { force: true });
  console.log('[pkg] pyinstaller (one-folder)');
  await run(PY, [
    '-m', 'PyInstaller',
    '--noconfirm', '--clean', '--onedir',
    '--name', NAME,
    '--distpath', PKG,
    '--workpath', join(HERE, 'build'),
    '--specpath', HERE,
    '--hidden-import', 'pipeline',
    '--hidden-import', 'musical_extend',
    '--collect-all', 'onnxruntime',
    '--console',
    join(HERE, 'serve.py'),
  ]);
  await rm(join(HERE, 'build'), { recursive: true, force: true });
}

const exe = join(OUT, process.platform === 'win32' ? `${NAME}.exe` : NAME);
if (!existsSync(exe)) fail(`build output missing: ${exe}`);

// ── stage only the weights the pipeline reads (fp16 LLM + fp32 codec) ─────────
console.log('[pkg] staging models + style tokens');
await rm(join(OUT, 'models'), { recursive: true, force: true });
await mkdir(join(OUT, 'models', 'mrt2_small', 'onnx_fp16'), { recursive: true });
await mkdir(join(OUT, 'models', 'spectrostream'), { recursive: true });
for (const file of ['encoder.onnx', 'embed.onnx', 'depth_step.onnx', 'temporal_step.onnx']) {
  await cp(join(HERE, 'models/mrt2_small/onnx_fp16', file), join(OUT, 'models/mrt2_small/onnx_fp16', file));
}
await cp(join(HERE, 'models/spectrostream/decoder.onnx'), join(OUT, 'models/spectrostream/decoder.onnx'));
await cp(join(HERE, 'style-tokens.json'), join(OUT, 'style-tokens.json'));
await rm(join(OUT, 'cache'), { recursive: true, force: true });
await mkdir(join(OUT, 'cache'), { recursive: true });

async function dirSize(path) {
  let total = 0;
  for (const entry of await readDirSafe(path)) total += entry;
  return total;
}
async function readDirSafe(path) {
  const { readdir } = await import('node:fs/promises');
  const out = [];
  for (const item of await readdir(path, { withFileTypes: true })) {
    const child = join(path, item.name);
    out.push(item.isDirectory() ? await dirSize(child) : (await stat(child)).size);
  }
  return out;
}

// ── self-test: boot the packaged exe and render a short take ──────────────────
console.log(`[pkg] self-test on port ${PORT}`);
const server = spawn(exe, [], {
  cwd: OUT,
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', THREADS: '4' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => { serverLog += chunk; process.stdout.write(`  │ ${chunk}`); });
server.stderr.on('data', (chunk) => { serverLog += chunk; process.stderr.write(`  │ ${chunk}`); });

let ok = false;
let clipBytes = null;
try {
  const base = `http://127.0.0.1:${PORT}`;
  let health = null;
  for (let i = 0; i < 80 && !health; i++) {
    health = await fetch(`${base}/health`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (!health) await sleep(250);
  }
  if (!health) throw new Error('packaged server did not answer /health');

  const prompt = JSON.parse(await readFile(join(HERE, '.build/prompts.json'), 'utf8'))[0];
  const created = await fetch(`${base}/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'selftest', prompt, durationS: 6 }),
  }).then((r) => r.json());

  let job = created;
  const started = Date.now();
  while (job.status !== 'ready') {
    if (job.status === 'failed') throw new Error(`job failed: ${job.error}`);
    if (Date.now() - started > 180_000) throw new Error('job timed out');
    await sleep(1000);
    job = await fetch(`${base}/jobs/${job.jobId}`).then((r) => r.json());
  }

  const wav = Buffer.from(await (await fetch(`${base}${job.url}`)).arrayBuffer());
  clipBytes = wav.length;
  const riff = wav.toString('ascii', 0, 4);
  const channels = wav.readUInt16LE(22);
  const rate = wav.readUInt32LE(24);
  let peak = 0;
  for (let i = 44; i + 1 < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)));
  const seconds = (wav.length - 44) / 4 / rate;

  const checks = {
    'server answers /health': !!health.ok,
    'take rendered in ≤180 s': true,
    'RIFF/wav + 48 kHz stereo': riff === 'RIFF' && channels === 2 && rate === 48000,
    'take is ~6 s': Math.abs(seconds - 6) < 0.3,
    'non-silent audio': peak > 500,
  };
  console.table(checks);
  ok = Object.values(checks).every(Boolean);
  console.log(`[pkg] take: ${seconds.toFixed(2)}s · peak ${peak} · ${(clipBytes / 1024).toFixed(0)} KB`);
  if (!ok) throw new Error('self-test checks failed');
} catch (error) {
  ok = false;
  console.error(`\n✗ ${error.message}`);
  if (serverLog) console.error('--- server log ---\n' + serverLog);
} finally {
  killTree(server);
  await sleep(500);
}

// ── summary ──────────────────────────────────────────────────────────────────
const total = await dirSize(OUT);
const summary = {
  exe,
  folder: OUT,
  sizeMB: Math.round(total / 1e6),
  cacheCleaned: true,
  selfTest: ok ? 'ok' : 'FAILED',
};
await rm(join(OUT, 'cache'), { recursive: true, force: true });
await writeFile(join(PKG, 'build-info.json'), JSON.stringify(summary, null, 2));
console.log('\n' + JSON.stringify(summary, null, 2));
console.log(ok ? 'PACKAGE OK' : 'PACKAGE FAILED');
process.exit(ok ? 0 : 1);
