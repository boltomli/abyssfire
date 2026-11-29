import { describe, expect, it } from 'vitest';
import { AudioLoader } from '../systems/audio/AudioLoader';
import { GenerativeMusicBridge } from '../systems/audio/GenerativeMusicBridge';
import {
  DEFAULT_MUSIC_SERVER, externalBgmKey, generatedBgmKey, musicSourceFor, normalizeMusicServer,
  readSearchParam, resolveMusicServer,
} from '../systems/audio/generatedMusic';
import {
  MUSIC_CLIP_SECONDS, ZONE_PROMPT_STYLES, composeMusicPrompt, stageIndex,
} from '../systems/audio/MusicPromptComposer';
import { buildMusicSourcePayload } from '../systems/audio/musicSourcePayload';
import { ZONE_THEMES, musicThemeId } from '../systems/audio/MusicEngine';
import { badgeViewFor } from '../ui/generatedMusicHud';
import type { MusicState } from '../systems/audio/types';

// ── helpers ──────────────────────────────────────────────────────────────────

const BASE = 'http://test';
const FAKE_AUDIO = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4]).buffer;

const fakeCtx = {
  decodeAudioData: async () => ({ duration: 20 }) as unknown as AudioBuffer,
} as unknown as AudioContext;

type Handler = () => Response | Promise<Response>;

interface FakeServer {
  fetch: typeof fetch;
  calls: string[];
}

function jsonHandler(body: unknown): Handler {
  return () => new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function audioHandler(): Handler {
  return () => new Response(FAKE_AUDIO, { status: 200, headers: { 'content-type': 'audio/wav' } });
}

/** Minimal fetch router: key = path (query allowed as a full-path key or bare path). */
function fakeServer(routes: Record<string, Handler>): FakeServer {
  const calls: string[] = [];
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const path = url.startsWith(BASE) ? url.slice(BASE.length) : url;
    const handler = routes[path] ?? routes[path.split('?')[0]];
    return handler ? handler() : new Response('{}', { status: 404 });
  };
  return { fetch: impl as typeof fetch, calls };
}

function makeBridge(routes: Record<string, Handler>, overrides: Record<string, unknown> = {}) {
  const loader = new AudioLoader();
  const ready: Array<{ theme: string; state: MusicState }> = [];
  const server = fakeServer(routes);
  const bridge = new GenerativeMusicBridge({
    loader,
    getContext: () => fakeCtx,
    serverUrl: BASE,
    onTakeReady: (theme, state) => ready.push({ theme, state }),
    fetchImpl: server.fetch,
    pollMs: 0,
    probeTimeoutMs: 200,
    jobTimeoutMs: 5_000,
    retryMs: 0,
    ...overrides,
  });
  return { bridge, loader, ready, calls: server.calls };
}

// ── prompt composer ──────────────────────────────────────────────────────────

describe('MusicPromptComposer', () => {
  it('has an English style for every music theme plus the title screen', () => {
    for (const theme of [...Object.keys(ZONE_THEMES), 'menu']) {
      const style = ZONE_PROMPT_STYLES[theme];
      expect(style, theme).toBeTruthy();
      expect(style).not.toMatch(/[\u4e00-\u9fff]/);
    }
  });

  it('maps phase, stage and threat onto one prompt', () => {
    const explore = composeMusicPrompt({ theme: 'emerald_plains', state: 'explore' });
    const combat = composeMusicPrompt({ theme: 'emerald_plains', state: 'combat', threat: 'high' });
    expect(explore).toBeTruthy();
    expect(combat).toBeTruthy();
    expect(explore!.prompt).toContain('pastoral');
    expect(explore!.prompt).toContain('exploration, no drums');
    expect(explore!.prompt).not.toContain('percussion');
    expect(combat!.prompt).toContain('driving percussion');
    expect(combat!.prompt).toContain('dark brooding undertone');
    expect(combat!.signature).not.toBe(explore!.signature);
  });

  it('never generates the victory stinger and knows unknown themes', () => {
    expect(composeMusicPrompt({ theme: 'emerald_plains', state: 'victory' })).toBeNull();
    expect(composeMusicPrompt({ theme: 'no_such_zone', state: 'explore' })).toBeNull();
    expect(MUSIC_CLIP_SECONDS.victory).toBe(0);
  });

  it('buckets progress into three acts and stays deterministic', () => {
    expect(stageIndex(0)).toBe(0);
    expect(stageIndex(0.34)).toBe(1);
    expect(stageIndex(0.99)).toBe(2);
    expect(stageIndex(Number.NaN)).toBe(0);

    const a = composeMusicPrompt({ theme: 'abyss_rift', state: 'explore', progress: 0.8 });
    const b = composeMusicPrompt({ theme: 'abyss_rift', state: 'explore', progress: 0.8 });
    const early = composeMusicPrompt({ theme: 'abyss_rift', state: 'explore', progress: 0.1 });
    expect(a!.prompt).toBe(b!.prompt);
    expect(a!.signature).toBe(b!.signature);
    expect(a!.prompt).toContain('climactic final section');
    expect(early!.prompt).toContain('understated opening');
    expect(a!.durationS).toBeGreaterThan(0);
    expect(a!.durationS).toBeLessThanOrEqual(30);
  });

  it('keys Abyss Labyrinth floors to the rift theme', () => {
    expect(musicThemeId('emerald_plains')).toBe('emerald_plains');
    expect(musicThemeId('dungeon_floor_3')).toBe('abyss_rift');
    expect(musicThemeId('nowhere')).toBeNull();
    expect(musicThemeId(null)).toBeNull();
  });
});

// ── keys / server resolution / precedence ────────────────────────────────────

describe('generated music keys and server override', () => {
  it('names content-pack and generated keys distinctly', () => {
    expect(externalBgmKey('abyss_rift', 'combat')).toBe('bgm_abyss_rift_combat');
    expect(generatedBgmKey('abyss_rift', 'combat')).toBe('bgm_gen_abyss_rift_combat');
    expect(generatedBgmKey('abyss_rift', 'combat')).not.toBe(externalBgmKey('abyss_rift', 'combat'));
  });

  it('normalises server addresses and treats off-values as disabled', () => {
    expect(normalizeMusicServer('localhost:8787')).toBe('http://localhost:8787');
    expect(normalizeMusicServer('http://127.0.0.1:8787/')).toBe('http://127.0.0.1:8787');
    expect(normalizeMusicServer('https://mac.local:9000')).toBe('https://mac.local:9000');
    for (const off of ['', '  ', 'off', 'OFF', 'none', '0', 'false', 'disabled']) {
      expect(normalizeMusicServer(off), off).toBeNull();
    }
    expect(normalizeMusicServer(null)).toBeNull();
    expect(normalizeMusicServer(undefined)).toBeNull();
  });

  it('reads the query parameter', () => {
    expect(readSearchParam('?mrt=http%3A%2F%2Fhost%3A1', 'mrt')).toBe('http://host:1');
    expect(readSearchParam('?mrt', 'mrt')).toBe('');
    expect(readSearchParam('?other=1', 'mrt')).toBeNull();
    expect(readSearchParam('', 'mrt')).toBeNull();
  });

  it('prefers the query string, then storage, and is opt-in by default', () => {
    expect(resolveMusicServer('?mrt=off', 'http://stored:1')).toBeNull();
    expect(resolveMusicServer('?mrt=http://query:2', 'http://stored:1')).toBe('http://query:2');
    // Bare `?mrt` = “use my local server”, not “disable”.
    expect(resolveMusicServer('?mrt', null)).toBe(DEFAULT_MUSIC_SERVER);
    expect(resolveMusicServer('?mrt=', null)).toBe(DEFAULT_MUSIC_SERVER);
    expect(resolveMusicServer('?mrt=localhost:9000', null)).toBe('http://localhost:9000');
    expect(resolveMusicServer('', 'http://stored:1')).toBe('http://stored:1');
    expect(resolveMusicServer('', 'off')).toBeNull();
    // Production default: no server at all — the shipped build never probes localhost.
    expect(resolveMusicServer('', null)).toBeNull();
    expect(resolveMusicServer(undefined, '')).toBeNull();
    expect(resolveMusicServer(undefined, null)).toBeNull();
  });

  it('prefers a generated take over the content pack over the score', () => {
    const generated = new Set([generatedBgmKey('emerald_plains', 'combat')]);
    expect(musicSourceFor('emerald_plains', 'combat', (k) => generated.has(k))).toBe('generated');

    const both = new Set([externalBgmKey('emerald_plains', 'combat')]);
    expect(musicSourceFor('emerald_plains', 'combat', (k) => both.has(k))).toBe('external');
    expect(musicSourceFor('emerald_plains', 'combat', () => false)).toBe('procedural');
  });
});

// ── bridge ───────────────────────────────────────────────────────────────────

describe('GenerativeMusicBridge', () => {
  it('stays quiet when no server answers', async () => {
    const { bridge, loader } = makeBridge({});
    bridge.request('emerald_plains', 'explore');
    await bridge.whenSettled(8);
    expect(bridge.getStatus().state).toBe('error');
    expect(bridge.getStatus().note).toBe('unreachable');
    expect(loader.has(generatedBgmKey('emerald_plains', 'explore'))).toBe(false);
  });

  it('installs a take the server already has cached', async () => {
    const { bridge, loader, ready, calls } = makeBridge({
      '/health': jsonHandler({ ok: true, backend: 'demo-synth' }),
      '/generate': jsonHandler({ status: 'ready', url: '/clips/abc.wav', backend: 'demo-synth' }),
      '/clips/abc.wav': audioHandler(),
    });

    bridge.request('emerald_plains', 'explore');
    await bridge.whenSettled(8);

    expect(loader.has(generatedBgmKey('emerald_plains', 'explore'))).toBe(true);
    expect(ready).toEqual([{ theme: 'emerald_plains', state: 'explore' }]);
    expect(bridge.getStatus()).toMatchObject({ state: 'ready', backend: 'demo-synth' });
    expect(bridge.getStatus().prompt).toContain('pastoral');
    expect(calls.some((c) => c.startsWith('POST http://test/generate'))).toBe(true);
  });

  it('polls a queued job until the take lands', async () => {
    let polls = 0;
    const { bridge, loader, ready } = makeBridge({
      '/health': jsonHandler({ ok: true }),
      '/generate': jsonHandler({ status: 'queued', jobId: 'job_7' }),
      '/jobs/job_7': () => {
        polls += 1;
        return polls < 3
          ? new Response(JSON.stringify({ status: 'running', progressS: polls * 4 }), { headers: { 'content-type': 'application/json' } })
          : new Response(JSON.stringify({ status: 'ready', url: '/clips/q.wav', backend: 'mrt2_small' }), { headers: { 'content-type': 'application/json' } });
      },
      '/clips/q.wav': audioHandler(),
    });

    bridge.request('twilight_forest', 'combat');
    await bridge.whenSettled(8);

    expect(polls).toBe(3);
    expect(loader.has(generatedBgmKey('twilight_forest', 'combat'))).toBe(true);
    expect(ready).toEqual([{ theme: 'twilight_forest', state: 'combat' }]);
    expect(bridge.getStatus().backend).toBe('mrt2_small');
  });

  it('reports a failed job without taking over', async () => {
    const { bridge, loader } = makeBridge({
      '/health': jsonHandler({ ok: true }),
      '/generate': jsonHandler({ status: 'queued', jobId: 'job_bad' }),
      '/jobs/job_bad': jsonHandler({ status: 'failed', error: 'oom' }),
    });

    bridge.request('anvil_mountains', 'explore');
    await bridge.whenSettled(8);

    expect(bridge.getStatus().state).toBe('error');
    expect(bridge.getStatus().note).toBe('oom');
    expect(loader.has(generatedBgmKey('anvil_mountains', 'explore'))).toBe(false);
  });

  it('supersedes the previous state instead of generating both', async () => {
    const { bridge, calls } = makeBridge({
      '/health': jsonHandler({ ok: true }),
      '/generate': jsonHandler({ status: 'queued', jobId: 'job_a' }),
      '/jobs/job_a': jsonHandler({ status: 'running' }),
    });

    bridge.request('emerald_plains', 'explore');
    await bridge.whenSettled(8);
    const exploreJobs = calls.filter((c) => c.startsWith('POST')).length;

    bridge.request('emerald_plains', 'combat');
    bridge.request('emerald_plains', 'combat');
    await bridge.whenSettled(8);

    const totalJobs = calls.filter((c) => c.startsWith('POST')).length;
    // One job for explore + exactly one for combat (the duplicate request is deduped).
    expect(exploreJobs).toBe(1);
    expect(totalJobs).toBe(2);
    expect(bridge.getStatus().theme).toBe('emerald_plains');
  });

  it('never asks for the victory stinger and does nothing when disabled', async () => {
    const { bridge, calls } = makeBridge({
      '/health': jsonHandler({ ok: true }),
      '/generate': jsonHandler({ status: 'ready', url: '/clips/x.wav' }),
    });
    bridge.request('emerald_plains', 'victory');
    await bridge.whenSettled(8);
    expect(calls).toEqual([]);

    const disabled = makeBridge({}, { serverUrl: null });
    disabled.bridge.request('emerald_plains', 'explore');
    await disabled.bridge.whenSettled(8);
    expect(disabled.calls).toEqual([]);
    expect(disabled.bridge.getStatus().state).toBe('off');
  });

  it('keeps the procedural score when decoding fails', async () => {
    const { bridge, loader } = makeBridge(
      {
        '/health': jsonHandler({ ok: true }),
        '/generate': jsonHandler({ status: 'ready', url: '/clips/broken.wav' }),
        '/clips/broken.wav': audioHandler(),
      },
      {
        getContext: () => ({
          decodeAudioData: async () => { throw new Error('bad wav'); },
        }) as unknown as AudioContext,
      },
    );
    bridge.request('scorching_desert', 'explore');
    await bridge.whenSettled(8);
    expect(bridge.getStatus().note).toBe('decode-failed');
    expect(loader.has(generatedBgmKey('scorching_desert', 'explore'))).toBe(false);
  });
});

describe('shipped build stays procedural by default', () => {
  it('never probes a local music server when nobody asked for one', async () => {
    const { audioManager } = await import('../systems/audio/AudioManager');
    const status = audioManager.getGeneratedMusicStatus();
    // No ?mrt=, no stored override ⇒ disabled: no fetch, no console noise, no
    // network at all. The procedural score is the shipped default.
    expect(status.server).toBeNull();
    expect(status.state).toBe('off');
    expect(audioManager.getMusicSource()).toBeNull();
  });

  it('keeps the music engine on the procedural score without a generated take', () => {
    const loader = new AudioLoader();
    expect(musicSourceFor('emerald_plains', 'explore', (key) => loader.has(key))).toBe('procedural');
    expect(musicSourceFor('abyss_rift', 'combat', (key) => loader.has(key))).toBe('procedural');
  });
});

// ── payload + badge rules ────────────────────────────────────────────────────

describe('music source payload and corner badge', () => {
  const baseStatus = {
    server: BASE,
    state: 'ready' as const,
    theme: 'emerald_plains',
    prompt: 'warm pastoral fantasy, exploration',
    backend: 'mrt2_small',
    note: null,
    key: generatedBgmKey('emerald_plains', 'explore'),
  };

  it('marks the payload generated only when the engine plays a generated take', () => {
    const generated = buildMusicSourcePayload({
      source: 'generated', theme: 'emerald_plains', state: 'explore', status: baseStatus,
    });
    expect(generated.source).toBe('generated');
    expect(badgeViewFor(generated).mode).toBe('live');

    const procedural = buildMusicSourcePayload({
      source: 'procedural', theme: 'emerald_plains', state: 'explore', status: baseStatus,
    });
    expect(procedural.source).toBe('procedural');
    expect(badgeViewFor(procedural).mode).toBe('hidden');
  });

  it('shows the dim chip while a take for the current state is still rendering', () => {
    const payload = buildMusicSourcePayload({
      source: 'procedural',
      theme: 'emerald_plains',
      state: 'combat',
      status: { ...baseStatus, state: 'queued', prompt: 'driving percussion' },
    });
    const view = badgeViewFor(payload);
    expect(view.mode).toBe('generating');
    expect(view.alpha).toBeLessThan(1);
  });

  it('hides the chip with no payload, no server, or an error', () => {
    expect(badgeViewFor(null).mode).toBe('hidden');
    expect(badgeViewFor(buildMusicSourcePayload({
      source: 'procedural', theme: 'menu', state: 'explore',
      status: { ...baseStatus, server: null, state: 'off', theme: null, prompt: null },
    })).mode).toBe('hidden');
    expect(badgeViewFor(buildMusicSourcePayload({
      source: 'procedural', theme: 'menu', state: 'explore',
      status: { ...baseStatus, state: 'error', note: 'unreachable' },
    })).mode).toBe('hidden');
  });
});
