/**
 * Checks the shipped generated bed pack (public/assets/audio/bgm_gen):
 * one beat-aligned Ogg per scene × state, manifest trustworthy enough for the
 * engine to loop on it.
 *
 * The pack is produced by `tools/mrt-desktop-embed/prepare_beds.py`; this test is the
 * gate that keeps it consistent with the scene registry and the procedural tempi.
 */
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCENE_THEMES } from '../systems/audio/musicScenes';
import { ZONE_SCORES } from '../systems/audio/MusicEngine';
import { barSeconds, bedMeta, bedUrl, isBarAligned, type BedManifest } from '../systems/audio/bgmBeds';

const DIR = join(process.cwd(), 'public/assets/audio/bgm_gen');
const manifest: BedManifest = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'));

/** Scenes that must have a bed: every theme-owned scene except the title screen's victory. */
const THEMES = [...new Set(Object.values(SCENE_THEMES))];
const STATES = ['explore', 'combat'] as const;

describe('shipped generated beds', () => {
  it('covers every scene theme for explore and combat', () => {
    const missing: string[] = [];
    for (const theme of THEMES) {
      for (const state of STATES) {
        const clip = bedMeta(manifest, theme, state);
        if (!clip) missing.push(`${theme}/${state}`);
      }
    }
    expect(missing).toEqual([]);
    expect(Object.keys(manifest.clips).length).toBeGreaterThanOrEqual(THEMES.length * STATES.length);
  });

  it('ships the audio file each manifest entry points at', () => {
    for (const [id, clip] of Object.entries(manifest.clips)) {
      expect(bedUrl(clip), id).toBe(`assets/audio/bgm_gen/${clip.file}`);
      const size = statSync(join(process.cwd(), 'public', bedUrl(clip))).size;
      // ~1 minute of Opus; anything far smaller is a truncated write.
      expect(size, id).toBeGreaterThan(300_000);
    }
  });

  it('uses the scene tempo so the bed sits on the score grid', () => {
    for (const theme of THEMES) {
      const score = ZONE_SCORES[theme];
      expect(score, theme).toBeDefined();
      for (const state of STATES) {
        const clip = bedMeta(manifest, theme, state)!;
        expect(clip.beatsPerBar, `${theme}/${state}`).toBe(score.beatsPerBar);
        expect(clip.bpm, `${theme}/${state}`).toBe(score.tempo);
      }
    }
  });

  it('loops on a downbeat: whole bars, and the loop window is the rendered length', () => {
    for (const [id, clip] of Object.entries(manifest.clips)) {
      expect(isBarAligned(clip), id).toBe(true);
      const samples = clip.loopEnd - clip.loopStart;
      const barSamples = barSeconds(clip) * clip.sampleRate;
      expect(Math.abs(samples - Math.round(samples / barSamples) * barSamples), id)
        .toBeLessThan(barSamples * 0.001); // ≤0.1 % of a bar = well under a 16th note
      // The decoder pays a few ms of Opus padding; loopEnd must not overshoot it.
      if (clip.decodedSamples) expect(clip.loopEnd, id).toBeLessThanOrEqual(clip.decodedSamples + 48);
      expect(clip.bars, id).toBe(Math.round(samples / barSamples));
    }
  });

  it('records the prompt it was generated from', () => {
    for (const [id, clip] of Object.entries(manifest.clips)) {
      expect(clip.prompt, id).toMatch(/[a-z]{3}/);
      expect(clip.prompt, id).not.toMatch(/[\u4e00-\u9fff]/); // MusicCoCa wants English
      expect(clip.backend, id).toBeTruthy();
    }
  });

  it('rejects malformed manifest entries instead of looping on them', () => {
    const bad: BedManifest = {
      version: 1,
      sampleRate: 48000,
      clips: {
        broken: {
          theme: 'broken', state: 'explore', file: 'broken.ogg', bpm: 0, beatsPerBar: 0,
          bars: 0, beats: 0, sampleRate: 48000, loopStart: 100, loopEnd: 100, durationSec: 0,
          prompt: '', backend: '',
        },
      },
    };
    expect(bedMeta(bad, 'broken', 'explore')).toBeNull();
    expect(bedMeta(null, 'emerald_plains', 'explore')).toBeNull();
    expect(bedMeta(manifest, 'no_such_theme', 'explore')).toBeNull();
  });
});
