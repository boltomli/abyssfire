/**
 * The ACE Music bed pack — the second generated-music source.
 *
 * The pack is built by tools/ace-music-beds/prepare_ace_beds.mjs from a local
 * ACE Music V1 Flash service (branch local/lan-entry). These tests guard:
 *
 *   - the shared theme table against the game's own music registry (a scene
 *     that changes tempo must not leave the ACE captions behind);
 *   - the pack key space, so the two packs never mix;
 *   - the ACE client against the mock service (rendering, the wall-clock
 *     budget that keeps one complete generation under three minutes, and the
 *     LAN entry cookie);
 *   - the bed builder itself: a bar-aligned clip and a manifest the engine
 *     can loop on.
 */
import { describe, expect, it, afterAll, beforeAll } from 'vitest';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SCENE_THEMES } from '../systems/audio/musicScenes';
import { ZONE_SCORES } from '../systems/audio/MusicEngine';
import { PHASE_PROMPT_STYLES, ZONE_PROMPT_STYLES } from '../systems/audio/MusicPromptComposer';
import {
  aceBgmKey,
  bedKeyForPack,
  generatedBgmKey,
  musicSourceFor,
  type BedPackId,
} from '../systems/audio/generatedMusic';
import {
  BED_PACKS,
  DEFAULT_BED_PACK,
  bedPackAvailable,
  normalizeBedPack,
  resolveBedPack,
} from '../systems/audio/bedPacks';
import { barSeconds, bedMeta, isBarAligned, type BedManifest } from '../systems/audio/bgmBeds';
import { createMockAceService } from '../../tools/ace-music-beds/mock_ace_service.mjs';
import {
  lanCookieToken,
  readWavHeader,
  renderTake,
  resolveAceConfig,
} from '../../tools/ace-music-beds/aceClient.mjs';

const THEMES_FILE = join(process.cwd(), 'tools/ace-music-beds/themes.json');
const table = JSON.parse(readFileSync(THEMES_FILE, 'utf8')) as {
  themes: Record<string, { bpm: number; beatsPerBar: number; label: string }>;
  states: Record<string, { label: string; caption: string }>;
  targetSeconds: number;
};

const THEMES = [...new Set(Object.values(SCENE_THEMES))];
const STATES = ['explore', 'combat'] as const;

const ACE_PACK_DIR = join(process.cwd(), 'public/assets/audio/bgm_gen_ace');
const ACE_MANIFEST = join(ACE_PACK_DIR, 'manifest.json');

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { encoding: 'utf8' }).status === 0;

/**
 * Runs a Node script without blocking the event loop — the mock ACE service
 * answers the child's requests from this process, so a blocking spawnSync
 * would deadlock it.
 */
function runNode(args: string[]): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd: process.cwd() });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

// ── the shared theme table ─────────────────────────────────────────────────────

describe('ACE theme table', () => {
  it('covers every scene theme the game can show', () => {
    expect(Object.keys(table.themes).sort()).toEqual(THEMES.slice().sort());
  });

  it('uses the tempo and metre of the procedural score it replaces', () => {
    for (const theme of THEMES) {
      const score = ZONE_SCORES[theme];
      const entry = table.themes[theme];
      expect(score, theme).toBeDefined();
      expect(entry, theme).toBeDefined();
      expect(entry.bpm, theme).toBe(score.tempo);
      expect(entry.beatsPerBar, theme).toBe(score.beatsPerBar);
    }
  });

  it('reuses the scene labels the game already generates from', () => {
    for (const theme of THEMES) {
      expect(table.themes[theme].label, theme).toBe(ZONE_PROMPT_STYLES[theme]);
    }
  });

  it('has an English caption per state, naming the tempo', () => {
    for (const state of STATES) {
      const entry = table.states[state];
      expect(entry, state).toBeDefined();
      expect(entry.label, state).toBe(PHASE_PROMPT_STYLES[state]);
      expect(entry.caption, state).not.toMatch(/[\u4e00-\u9fff]/);
      expect(entry.caption, state).toContain('{label}');
      expect(entry.caption, state).toContain('{bpm}');
    }
  });
});

// ── the pack key space ────────────────────────────────────────────────────────

describe('bed packs', () => {
  it('keeps the two packs in separate namespaces', () => {
    expect(bedKeyForPack('mrt', 'emerald_plains', 'explore')).toBe(generatedBgmKey('emerald_plains', 'explore'));
    expect(bedKeyForPack('ace', 'emerald_plains', 'explore')).toBe(aceBgmKey('emerald_plains', 'explore'));
    expect(bedKeyForPack('ace', 'emerald_plains', 'explore')).not.toBe(bedKeyForPack('mrt', 'emerald_plains', 'explore'));
    expect(BED_PACKS.ace.dir).not.toBe(BED_PACKS.mrt.dir);
  });

  it('reads the choice from the query string, then storage, then the default', () => {
    expect(resolveBedPack('?bgm=ace', 'mrt')).toBe('ace');
    expect(resolveBedPack('?bgm=mrt', 'ace')).toBe('mrt');
    expect(resolveBedPack('', 'ace')).toBe('ace');
    expect(resolveBedPack(undefined, null)).toBe(DEFAULT_BED_PACK);
    expect(resolveBedPack('?bgm=nonsense', 'ace')).toBe('ace');
    expect(resolveBedPack('?bgm=nonsense', null)).toBe(DEFAULT_BED_PACK);
    expect(normalizeBedPack('ACE')).toBe('ace');
    expect(normalizeBedPack('nope')).toBeNull();
  });

  it('picks the layer of the selected pack', () => {
    const ace = new Set([bedKeyForPack('ace', 'abyss_rift', 'combat')]);
    expect(musicSourceFor('abyss_rift', 'combat', (k) => ace.has(k), 'ace')).toBe('generated');
    // The Magenta pack is not loaded while the ACE pack is selected.
    expect(musicSourceFor('abyss_rift', 'combat', (k) => ace.has(k), 'mrt')).toBe('procedural');
  });
});

// ── the ACE client ────────────────────────────────────────────────────────────

describe('ACE client', () => {
  let service: Awaited<ReturnType<typeof createMockAceService>> | null = null;

  beforeAll(async () => {
    service = await createMockAceService({ port: 0, speed: 400 });
  });

  afterAll(async () => {
    await service?.close();
  });

  it('derives the LAN entry cookie from the local password', () => {
    const expected = createHash('sha256').update('acemusic-lan:secret').digest('hex').slice(0, 32);
    expect(lanCookieToken('secret')).toBe(expected);
    expect(resolveAceConfig({ url: 'http://h:1', password: 'secret' }).cookie).toBe('acemusic_lan=' + expected);
    expect(resolveAceConfig({ url: 'http://h:1' }).cookie).toBe('');
  });

  it('renders a take and reports its length', async () => {
    const config = resolveAceConfig({ url: service!.url });
    const take = await renderTake(config, {
      caption: 'Instrumental video game background music, calm forest, 76 BPM',
      durationS: 12,
      seed: 7,
      budgetMs: 30_000,
      pollMs: 50,
    });
    expect(take.truncated).toBe(false);
    expect(take.seconds).toBeGreaterThan(10);
    const header = readWavHeader(take.wav);
    expect(header.sampleRate).toBe(48_000);
    expect(header.channels).toBe(2);
    expect(header.frames).toBeGreaterThan(10 * 48_000);
  });

  it('stops a take that would run past the budget and keeps what was rendered', async () => {
    const slow = await createMockAceService({ port: 0, speed: 1 });
    try {
      const take = await renderTake(resolveAceConfig({ url: slow.url }), {
        caption: 'Instrumental battle music',
        durationS: 60,
        seed: 11,
        budgetMs: 60,
        pollMs: 10,
      });
      expect(take.truncated).toBe(true);
      // A complete generation stays inside its budget…
      expect(take.elapsedMs).toBeLessThan(5_000);
      // …and what was rendered is still usable audio.
      expect(readWavHeader(take.wav).frames).toBeGreaterThan(0);
    } finally {
      await slow.close();
    }
  });
});

// ── the bed builder ───────────────────────────────────────────────────────────

describe.skipIf(!hasFfmpeg)('ACE bed builder', () => {
  it('writes a bar-aligned clip and a manifest the engine can loop on', async () => {
    const service = await createMockAceService({ port: 0, speed: 400 });
    const out = await mkdtemp(join(tmpdir(), 'ace-beds-test-'));
    try {
      const result = await runNode([
        'tools/ace-music-beds/prepare_ace_beds.mjs',
        '--only', 'menu',
        '--states', 'explore',
        '--seconds', '12',
        '--budget', '60',
        '--url', service.url,
        '--out', out,
      ]);
      expect(result.status, result.stderr).toBe(0);

      const manifest: BedManifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
      const clip = bedMeta(manifest, 'menu', 'explore');
      expect(clip).not.toBeNull();
      expect(clip!.backend).toBe('ace-music-v1-flash');
      expect(clip!.file).toBe('menu_explore.ogg');
      expect(clip!.bars).toBeGreaterThan(0);
      expect(isBarAligned(clip!)).toBe(true);

      // The loop window is a whole number of bars at the theme's tempo.
      const barSamples = barSeconds(clip!) * clip!.sampleRate;
      const samples = clip!.loopEnd - clip!.loopStart;
      expect(Math.abs(samples - Math.round(samples / barSamples) * barSamples))
        .toBeLessThan(barSamples * 0.001);
      expect(clip!.bars).toBe(Math.round(samples / barSamples));
      expect(clip!.loopEnd).toBeLessThanOrEqual(clip!.decodedSamples! + 48);

      const file = join(out, clip!.file);
      expect(existsSync(file)).toBe(true);
      expect(statSync(file).size).toBeGreaterThan(1000);
    } finally {
      await rm(out, { recursive: true, force: true });
      await service.close();
    }
  }, 120_000);
});

// ── the shipped pack (only when it was built) ──────────────────────────────────

describe('shipped ACE bed pack', () => {
  const built = existsSync(ACE_MANIFEST);
  const manifest: BedManifest | null = built
    ? JSON.parse(readFileSync(ACE_MANIFEST, 'utf8'))
    : null;

  it.runIf(built)('covers every scene theme for explore and combat', () => {
    const missing: string[] = [];
    for (const theme of THEMES) {
      for (const state of STATES) {
        if (!bedMeta(manifest, theme, state)) missing.push(`${theme}/${state}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it.runIf(built)('ships the audio file each manifest entry points at', () => {
    for (const [id, clip] of Object.entries(manifest!.clips)) {
      const path = join(ACE_PACK_DIR, clip.file);
      expect(existsSync(path), id).toBe(true);
      expect(statSync(path).size, id).toBeGreaterThan(100_000);
    }
  });

  it.runIf(built)('loops on a downbeat of the theme tempo', () => {
    for (const [id, clip] of Object.entries(manifest!.clips)) {
      expect(isBarAligned(clip), id).toBe(true);
      const barSamples = barSeconds(clip) * clip.sampleRate;
      const samples = clip.loopEnd - clip.loopStart;
      expect(Math.abs(samples - Math.round(samples / barSamples) * barSamples), id)
        .toBeLessThan(barSamples * 0.001);
      // The tempo follows the scene (ACE is told which tempo to write in).
      expect(Math.abs(clip.bpm - table.themes[clip.theme].bpm), id)
        .toBeLessThanOrEqual(2);
      expect(clip.beatsPerBar, id).toBe(table.themes[clip.theme].beatsPerBar);
      expect(clip.backend, id).toBe('ace-music-v1-flash');
    }
  });

  it('is optional: the game works without it', () => {
    if (!built) {
      expect(existsSync(ACE_MANIFEST)).toBe(false);
      // No manifest, no clips — the engine falls back to the score.
      expect(bedPackAvailable('ace')).toBe(false);
    }
  });
});
