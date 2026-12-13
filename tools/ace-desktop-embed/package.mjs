#!/usr/bin/env node
/**
 * Packaging for the built-in ACE form (docs/plans/2026-12-13-ace-builtin.md,
 * milestone M3) — **build artifacts never enter the repo**.
 *
 * The desktop app ships our Node sidecar, a Node runtime and (when it is
 * available on this machine) the `acemusic` program:
 *
 *   .pkg/node/node[.exe]        a copy of the Node that runs this script
 *   .pkg/music-server/server.mjs  our sidecar (drives the ACE service)
 *   .pkg/ace-music-beds/*.mjs   the modules the sidecar imports
 *   .pkg/acemusic/acemusic[.exe]  the ACE program (optional: Apache-2.0, and
 *                                 it pulls the 13 GB of weights itself)
 *
 * The Tauri bundle ships those as resources (src-tauri/tauri.ace.conf.json):
 *
 *   node tools/ace-desktop-embed/package.mjs
 *   npm run tauri build -- --config src-tauri/tauri.ace.conf.json
 *
 * The self-test runs the staged sidecar against a stand-in `acemusic`
 * program (src/__tests__/fixtures), so no model is needed to check that the
 * orchestration works.
 */
import { spawn } from 'node:child_process';
import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const PKG = join(HERE, '.pkg');
const PORT = 8798;
const MOCK_PORT = 8797;

const args = new Set(process.argv.slice(2));
const skipSelfTest = args.has('--no-self-test');
const skipBuild = args.has('--no-build');

/** --acemusic-src <path> — build the program from a local checkout. */
const srcArgIndex = process.argv.indexOf('--acemusic-src');
const ACEMUSIC_SRC = srcArgIndex >= 0
  ? process.argv[srcArgIndex + 1]
  : (process.env.ACEMUSIC_SRC ?? '');
if (srcArgIndex >= 0 && !ACEMUSIC_SRC) fail('--acemusic-src needs a path to the ACE checkout');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function fail(message) {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

/** The `acemusic` program, if this machine has one. */
function findAcemusic() {
  const name = process.platform === 'win32' ? 'acemusic.exe' : 'acemusic';
  const candidates = [];
  if (process.env.ACEMUSIC_BIN) candidates.push(process.env.ACEMUSIC_BIN);
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) candidates.push(join(process.env.LOCALAPPDATA, 'acemusic', name));
  } else {
    candidates.push(join(process.env.HOME ?? '', '.local', 'share', 'acemusic', name));
  }
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

/**
 * Builds the program from a local checkout (Apache-2.0, so it can be bundled).
 *
 * The Rust CLI embeds the Python sources and `uv.lock`, so the binary alone
 * can prepare its own model environment — no Python is shipped.
 */
async function buildAcemusic(source) {
  const name = process.platform === 'win32' ? 'acemusic.exe' : 'acemusic';
  const target = join(source, 'target', 'release', name);
  if (skipBuild && existsSync(target)) {
    console.log(`  · acemusic: reusing ${target}`);
    return target;
  }
  console.log(`  · building acemusic (cargo build --release --locked) in ${source}`);
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync('cargo', ['build', '--release', '--locked'], {
    cwd: source,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.status !== 0 || !existsSync(target)) {
    fail(`cargo build failed in ${source} (exit ${result.status}) — the program was not produced`);
  }
  console.log(`  · acemusic → ${target}`);
  return target;
}

async function dirSize(path) {
  const { readdir } = await import('node:fs/promises');
  let total = 0;
  for (const entry of await readdir(path)) {
    const child = join(path, entry);
    const info = await stat(child);
    total += info.isDirectory() ? await dirSize(child) : info.size;
  }
  return total;
}

// ── stage ────────────────────────────────────────────────────────────────────
console.log('[pkg] staging the built-in ACE form');

await rm(PKG, { recursive: true, force: true });
await mkdir(join(PKG, 'node'), { recursive: true });
await mkdir(join(PKG, 'music-server'), { recursive: true });
await mkdir(join(PKG, 'ace-music-beds'), { recursive: true });
await mkdir(join(PKG, 'acemusic'), { recursive: true });

// The Node runtime that runs this script.
const nodeName = process.platform === 'win32' ? 'node.exe' : 'node';
const nodeTarget = join(PKG, 'node', nodeName);
await cp(process.execPath, nodeTarget);
console.log(`  · node → ${nodeTarget}`);

// The sidecar and the modules it imports (the relative import
// `../ace-music-beds/aceClient.mjs` has to keep working).
await cp(join(ROOT, 'tools', 'mrt-music-server', 'server.mjs'), join(PKG, 'music-server', 'server.mjs'));
for (const file of ['aceClient.mjs', 'aceService.mjs']) {
  await cp(join(ROOT, 'tools', 'ace-music-beds', file), join(PKG, 'ace-music-beds', file));
}
console.log('  · sidecar + ace-music-beds');

// The ACE program: built from the local checkout when one is given,
// otherwise taken from an existing installation — optional either way
// (the game works without it and says so).
let acemusic = null;
if (ACEMUSIC_SRC) {
  if (!existsSync(ACEMUSIC_SRC)) fail(`no such ACE checkout: ${ACEMUSIC_SRC}`);
  acemusic = await buildAcemusic(ACEMUSIC_SRC);
} else {
  acemusic = findAcemusic();
}
if (acemusic) {
  const target = join(PKG, 'acemusic', process.platform === 'win32' ? 'acemusic.exe' : 'acemusic');
  await cp(acemusic, target);
  console.log(`  · acemusic → ${target}`);
  // Apache-2.0: the licence travels with the code we redistribute.
  for (const licence of ['LICENSE']) {
    const from = ACEMUSIC_SRC ? join(ACEMUSIC_SRC, licence) : null;
    if (from && existsSync(from)) await cp(from, join(PKG, 'acemusic', 'LICENSE'));
  }
} else {
  await writeFile(
    join(PKG, 'acemusic', 'README.txt'),
    'The ACE Music program was not found on this machine, so it is not bundled.\n'
      + 'Install it (or set ACEMUSIC_BIN) and re-run tools/ace-desktop-embed/package.mjs.\n'
      + 'The game then reports “ACE not installed” and keeps playing the shipped beds.\n',
    'utf8',
  );
  console.log('  · acemusic: not found (pass --acemusic-src <checkout> to build it)');
}

// ── self-test ────────────────────────────────────────────────────────────────
let selfTest = 'skipped';
if (!skipSelfTest) {
  console.log(`[pkg] self-test on port ${PORT}`);
  const stateDir = join(PKG, '.selftest');
  await rm(stateDir, { recursive: true, force: true });
  await mkdir(stateDir, { recursive: true });

  // A stand-in for the real program (the real one needs the 13 GB model).
  const fakeCli = join(ROOT, 'src', '__tests__', 'fixtures', 'fake-acemusic.mjs');
  const launcher = join(stateDir, process.platform === 'win32' ? 'acemusic.cmd' : 'acemusic');
  if (process.platform === 'win32') {
    await writeFile(launcher, `@echo off\r\n"${process.execPath}" "${fakeCli}" %*\r\n`, 'utf8');
  } else {
    await writeFile(launcher, `#!/bin/sh\nexec "${process.execPath}" "${fakeCli}" "$@"\n`, 'utf8');
    await (await import('node:fs/promises')).chmod(launcher, 0o755);
  }

  const cacheDir = join(stateDir, 'cache');
  const server = spawn(process.execPath, [join(PKG, 'music-server', 'server.mjs'), '--ace'], {
    cwd: PKG,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      ACEMUSIC_BIN: launcher,
      ACE_URL: `http://127.0.0.1:${MOCK_PORT}`,
      MRT_CACHE_DIR: cacheDir,
      FAKE_ACE_STATE: stateDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (chunk) => { serverLog += chunk; });
  server.stderr.on('data', (chunk) => { serverLog += chunk; });

  const base = `http://127.0.0.1:${PORT}`;
  const checks = {};
  try {
    let health = null;
    for (let i = 0; i < 60 && !health; i++) {
      health = await fetch(`${base}/health`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
      if (!health) await sleep(150);
    }
    checks['sidecar answers /health'] = !!health;

    const status = await fetch(`${base}/ace/status`).then((r) => r.json());
    checks['the program is found'] = status.installed === true;

    const started = await fetch(`${base}/ace/start`, { method: 'POST' }).then((r) => r.json());
    checks['the service starts'] = started.started === true;

    const after = await fetch(`${base}/ace/status`).then((r) => r.json());
    checks['the service answers'] = after.reachable === true && after.readiness === 'ready';

    const stopped = await fetch(`${base}/ace/stop`, { method: 'POST' }).then((r) => r.json());
    checks['the service stops'] = stopped.stopped === true;

    const ok = Object.values(checks).every(Boolean);
    console.table(checks);
    selfTest = ok ? 'ok' : 'FAILED';
    if (!ok) throw new Error('self-test checks failed');
  } catch (error) {
    selfTest = 'FAILED';
    console.error(`\n✗ ${error.message}`);
    if (serverLog) console.error('--- sidecar log ---\n' + serverLog);
  } finally {
    server.kill();
    await sleep(300);
    await rm(stateDir, { recursive: true, force: true });
  }
}

// ── summary ──────────────────────────────────────────────────────────────────
const total = await dirSize(PKG);
const summary = {
  pkg: PKG,
  sizeMB: Math.round(total / 1e6),
  acemusic: acemusic ? 'bundled' : 'not bundled',
  selfTest,
};
await writeFile(join(PKG, 'build-info.json'), JSON.stringify(summary, null, 2));
console.log('\n' + JSON.stringify(summary, null, 2));
console.log(selfTest === 'FAILED' ? 'PACKAGE FAILED' : 'PACKAGE OK');
process.exit(selfTest === 'FAILED' ? 1 : 0);
