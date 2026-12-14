/**
 * The local ACE service manager — the built-in orchestration (M3).
 *
 * The real `acemusic` program needs the 13 GB model; these tests drive the
 * same code paths through a stand-in CLI that starts the mock service, so the
 * orchestration is verified without a model.
 */
import { describe, expect, it, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AceService,
  candidateBinaries,
  parseAddress,
} from '../../tools/ace-music-beds/aceService.mjs';
import { AceServiceClient, parseAceStatus } from '../systems/audio/aceService';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const FAKE_CLI = join(HERE, 'fixtures', 'fake-acemusic.mjs');

const stateDir = mkdtempSync(join(tmpdir(), 'ace-state-'));
process.env.FAKE_ACE_STATE = stateDir;

/** A launcher the platform can execute (a .cmd on Windows, a script elsewhere). */
function makeLauncher(): string {
  if (process.platform === 'win32') {
    const file = join(stateDir, 'acemusic.cmd');
    writeFileSync(file, '@echo off\r\n"' + process.execPath + '" "' + FAKE_CLI + '" %*\r\n', 'utf8');
    return file;
  }
  const file = join(stateDir, 'acemusic');
  writeFileSync(file, '#!/bin/sh\nexec "' + process.execPath + '" "' + FAKE_CLI + '" "$@"\n', 'utf8');
  chmodSync(file, 0o755);
  return file;
}

const binary = makeLauncher();

afterAll(() => {
  rmSync(stateDir, { recursive: true, force: true });
});

describe('ACE service discovery', () => {
  it('reads the address out of the program output', () => {
    expect(parseAddress('service at http://127.0.0.1:23765')).toBe('http://127.0.0.1:23765');
    expect(parseAddress('127.0.0.1:23801')).toBe('http://127.0.0.1:23801');
    expect(parseAddress('no service running')).toBeNull();
    expect(parseAddress('')).toBeNull();
  });

  it('looks in the places the official installer puts it', () => {
    const candidates = candidateBinaries({ ACEMUSIC_BIN: 'C:/x/acemusic.exe', PATH: 'C:/bin' }, 'win32');
    expect(candidates[0]).toBe('C:/x/acemusic.exe');
    expect(candidates.some((c) => c.includes('acemusic'))).toBe(true);
    // The PATH entry is searched too (the separator is the platform's).
    expect(candidates.some((c) => c.includes('bin') && c.endsWith('acemusic.exe'))).toBe(true);
  });
});

describe('ACE service lifecycle', () => {
  // A port of its own: a real ACE service may well be running on 23765 here,
  // and the suite must not depend on that.
  const TEST_URL = 'http://127.0.0.1:23999';
  const service = new AceService({
    binary,
    url: TEST_URL,
    env: { ...process.env, FAKE_ACE_STATE: stateDir },
  });

  it('reports the program and whether the service answers', async () => {
    const status = await service.status();
    expect(status.installed).toBe(true);
    expect(status.binary).toBe(binary);
    expect(status.reachable).toBe(false);
  });

  it('starts the service and waits until it answers', async () => {
    const result = await service.start({ timeoutMs: 20_000 });
    expect(result.started, JSON.stringify(result)).toBe(true);
    expect(result.address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

    const status = await service.status();
    expect(status.reachable).toBe(true);
    expect(status.readiness).toBe('ready');

    // A second start is a no-op rather than a second service.
    const again = await service.start({ timeoutMs: 5_000 });
    expect(again.started).toBe(false);
    expect(again.alreadyRunning).toBe(true);

    const stopped = await service.stop();
    expect(stopped.stopped).toBe(true);
  }, 60_000);

  it('reports the plan the service would pick', async () => {
    const hardware = await service.hardware();
    expect(hardware.ok).toBe(true);
    expect(hardware.text).toContain('recommended');
  });

  it('downloads the weights through the program', async () => {
    const result = await service.download();
    expect(result.started).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const status = await service.status();
    expect(status.download.running).toBe(false);
    expect(status.download.log.join(' ')).toContain('downloaded part');
  }, 30_000);
});

describe('sidecar ACE endpoints', () => {
  const PORT = 8791;
  const cache = mkdtempSync(join(tmpdir(), 'ace-sidecar-cache-'));
  let child: ReturnType<typeof spawn> | null = null;

  const call = async (path: string, init?: RequestInit) => {
    const response = await fetch('http://127.0.0.1:' + PORT + path, init);
    return { status: response.status, body: await response.json() };
  };

  it('starts, reports and stops the service', async () => {
    child = spawn(process.execPath, ['tools/mrt-music-server/server.mjs', '--ace'], {
      env: {
        ...process.env,
        PORT: String(PORT),
        ACE_URL: 'http://127.0.0.1:23999',
        ACEMUSIC_BIN: binary,
        MRT_CACHE_DIR: cache,
        FAKE_ACE_STATE: stateDir,
      },
      stdio: 'ignore',
    });

    let up = false;
    for (let i = 0; i < 40 && !up; i++) {
      up = await fetch('http://127.0.0.1:' + PORT + '/health').then((r) => r.ok).catch(() => false);
      if (!up) await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect(up).toBe(true);

    const before = await call('/ace/status');
    expect(before.body.installed).toBe(true);

    const started = await call('/ace/start', { method: 'POST' });
    expect(started.body.started, JSON.stringify(started.body)).toBe(true);

    const after = await call('/ace/status');
    expect(after.body.reachable).toBe(true);
    expect(after.body.readiness).toBe('ready');

    const stopped = await call('/ace/stop', { method: 'POST' });
    expect(stopped.body.stopped).toBe(true);

    child.kill();
    child = null;
    rmSync(cache, { recursive: true, force: true });
  }, 90_000);
});

// ── the game-side client ─────────────────────────────────────────────────────

describe('the game-side ACE client', () => {
  it('parses the status the sidecar reports', () => {
    const status = parseAceStatus({
      installed: true,
      binary: 'C:/acemusic.exe',
      address: 'http://127.0.0.1:23765',
      reachable: true,
      readiness: 'ready',
      busy: false,
      lmBackend: 'vllm',
      audioBackend: 'cuda',
      download: { running: false, code: 0, log: ['ready'] },
    });
    expect(status.installed).toBe(true);
    expect(status.address).toBe('http://127.0.0.1:23765');
    expect(status.readiness).toBe('ready');
    expect(status.download.log).toEqual(['ready']);
  });

  it('survives a malformed answer', () => {
    const status = parseAceStatus(null);
    expect(status.installed).toBe(false);
    expect(status.reachable).toBe(false);
    expect(status.download.log).toEqual([]);
  });

  it('asks the sidecar about the service', async () => {
    const calls: string[] = [];
    const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(`${init?.method ?? 'GET'} ${url}`);
      return new Response(JSON.stringify({ installed: true, reachable: false }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const client = new AceServiceClient({ serverUrl: 'http://127.0.0.1:8787', fetchImpl: impl as typeof fetch });
    const status = await client.status();
    expect(status?.installed).toBe(true);
    expect(calls[0]).toBe('GET http://127.0.0.1:8787/ace/status');

    await client.start();
    expect(calls[1]).toBe('POST http://127.0.0.1:8787/ace/start');
    await client.stop();
    expect(calls[2]).toBe('POST http://127.0.0.1:8787/ace/stop');
    await client.download();
    expect(calls[3]).toBe('POST http://127.0.0.1:8787/ace/download');
  });

  it('is disabled without a music server', async () => {
    const client = new AceServiceClient({ serverUrl: null });
    expect(client.available).toBe(false);
    expect(await client.status()).toBeNull();
  });
});

// The real program, when this machine has one built (ACEMUSIC_BIN points at
// it). Skipped otherwise, so the suite stays green without a build.
const REAL_BINARY = process.env.ACEMUSIC_BIN ?? '';

describe.skipIf(!REAL_BINARY)('the real acemusic program', () => {
  const service = new AceService({ binary: REAL_BINARY });

  it('is found and answers', async () => {
    expect(service.locate()).toBe(REAL_BINARY);
    const status = await service.status();
    expect(status.installed).toBe(true);
    expect(status.binary).toBe(REAL_BINARY);
  }, 60_000);

  it('reports the hardware it would use', async () => {
    const hardware = await service.hardware();
    expect(hardware.ok).toBe(true);
    expect(hardware.text.length).toBeGreaterThan(0);
  }, 60_000);

  it('reports where the service answers, if it runs', async () => {
    const address = await service.address();
    // Either nothing runs here, or the service answers on a local address.
    if (address !== null) expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  }, 60_000);
});
