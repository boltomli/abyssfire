/**
 * Shipped generated beds: one pre-rendered, beat-aligned clip per scene + music state.
 *
 * `prepare_beds.py` writes `public/assets/audio/bgm_gen/<theme>_<state>.ogg` plus a
 * `manifest.json` that Vite injects as `__BGM_GEN_BEDS__`. The same clips are loaded
 * into the `bgm_gen_{theme}_{state}` AudioLoader keys a live sidecar take uses, so:
 *
 *   - the pack plays by default, offline, with no `?mrt` and no model;
 *   - a locally generated take simply replaces it (same key, same precedence);
 *   - the HUD badge is honest either way — the layer really is generated music.
 *
 * Beat metadata lets the loop source use exact loop points and gives later
 * beat-synced transitions (stingers, bar-aligned crossfades) a reference.
 */

import type { MusicState } from './types';

export interface BedClip {
  theme: string;
  state: MusicState;
  /** File name inside `assets/audio/bgm_gen/`. */
  file: string;
  bpm: number;
  beatsPerBar: number;
  /** Whole bars in the clip — the reason the loop lands on a downbeat. */
  bars: number;
  beats: number;
  sampleRate: number;
  /** Loop window in samples (the buffer the browser decodes). */
  loopStart: number;
  loopEnd: number;
  durationSec: number;
  /** Samples the encoded file actually decodes to (Opus padding makes it a few ms longer). */
  decodedSamples?: number;
  prompt: string;
  backend: string;
  /** Engine that rendered the clip (e.g. `ace-music-v1-flash`). */
  engine?: string;
  /** Seed the take was rendered with. */
  seed?: number;
  /** True when the take hit the wall-clock budget and was cut short. */
  truncated?: boolean;
  /** Length that was asked for, in seconds. */
  requestedSeconds?: number;
  /** Length that was actually kept, in seconds. */
  generatedSec?: number;
}

export interface BedManifest {
  version: number;
  sampleRate: number;
  clips: Record<string, BedClip>;
  /** Folder under public/assets/audio that holds the pack. */
  dir?: string;
  /** Engine that produced the pack. */
  engine?: string;
}

/** Beat/loop metadata for one scene + state, or null when the pack has no clip. */
export function bedMeta(manifest: BedManifest | null | undefined, theme: string, state: MusicState): BedClip | null {
  if (!manifest?.clips) return null;
  const clip = manifest.clips[`${theme}_${state}`];
  if (!clip) return null;
  // Guard against a hand-edited manifest: loop window must be sane.
  if (!(clip.loopEnd > clip.loopStart) || clip.bpm <= 0 || clip.beatsPerBar <= 0) return null;
  return clip;
}

/** Bar length in seconds for a clip (used by beat-synced crossfades). */
export function barSeconds(clip: BedClip): number {
  return (clip.beatsPerBar * 60) / clip.bpm;
}

/**
 * Relative URL of a clip's Ogg inside the built game.
 *
 * The folder is the pack's (bgm_gen for the Magenta RealTime pack,
 * bgm_gen_ace for the ACE Music pack).
 */
export function bedUrl(clip: BedClip, dir = 'bgm_gen'): string {
  return `assets/audio/${dir}/${clip.file}`;
}

/** True when a decoded bed would loop on a downbeat (whole bars). */
export function isBarAligned(clip: BedClip): boolean {
  const barSamples = barSeconds(clip) * clip.sampleRate;
  const samples = clip.loopEnd - clip.loopStart;
  return Math.abs(samples - Math.round(samples / barSamples) * barSamples) < 2 * barSamples * 0.01;
}
