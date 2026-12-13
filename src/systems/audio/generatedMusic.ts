/**
 * Shared definitions for AI-generated background music (Magenta RealTime 2).
 *
 * The game ships no model: an optional local *music server* (tools/mrt-music-server)
 * generates a take per zone + music state, the browser decodes it into the
 * AudioLoader under a `bgm_gen_*` key, and MusicEngine prefers that key over the
 * external content pack and the procedural score. Everything here is pure so the
 * key names, server resolution and source precedence can be unit tested.
 */

import type { MusicState } from './types';

/** AudioLoader key prefix for takes that came out of the generator. */
export const GENERATED_BGM_PREFIX = 'bgm_gen_';

/**
 * AudioLoader key prefix for the ACE Music bed pack.
 *
 * The two packs live in separate namespaces so the player can switch between
 * them at runtime and a live sidecar take can replace the bed of the pack that
 * is currently selected.
 */
export const ACE_BGM_PREFIX = 'bgm_gen_ace_';

/**
 * Which generated-music pack the player listens to.
 *
 * - `mrt` — the shipped Magenta RealTime 2 bed pack (the default);
 * - `ace` — the shipped ACE Music V1 Flash bed pack.
 */
export type BedPackId = 'mrt' | 'ace';

/** AudioLoader key prefix for the pre-generated content pack (public/assets/audio/bgm). */
export const EXTERNAL_BGM_PREFIX = 'bgm_';

/** Where the game looks for the local music server when the player asks for it with a bare `?mrt`. */
export const DEFAULT_MUSIC_SERVER = 'http://127.0.0.1:8787';

/** Query parameter that overrides (or disables) the music server: `?mrt=off`, `?mrt=http://host:8787`. */
export const MUSIC_SERVER_PARAM = 'mrt';

/** localStorage key that persists the same override. */
export const MUSIC_SERVER_STORAGE_KEY = 'abyssfire_music_server';

/** Which layer the music engine is currently playing. */
export type BgmSource = 'none' | 'procedural' | 'external' | 'generated';

/** Generation lifecycle reported by the bridge (drives the HUD badge). */
export type GenerationState = 'off' | 'probing' | 'queued' | 'ready' | 'error';

/** Content-pack key: `assets/audio/bgm/{zoneId}_{state}.mp3` (see AudioManager). */
export function externalBgmKey(zoneId: string, state: MusicState): string {
  return `${EXTERNAL_BGM_PREFIX}${zoneId}_${state}`;
}

/**
 * Generated-take key. Keyed by the *theme* (musicThemeId) rather than the zone so
 * Abyss Labyrinth floors reuse the rift's takes, mirroring MusicEngine's fallback.
 */
export function generatedBgmKey(themeId: string, state: MusicState): string {
  return `${GENERATED_BGM_PREFIX}${themeId}_${state}`;
}

/** AudioLoader key of an ACE Music bed. */
export function aceBgmKey(themeId: string, state: MusicState): string {
  return `${ACE_BGM_PREFIX}${themeId}_${state}`;
}

/** AudioLoader key a pack stores its clips under. */
export function bedKeyForPack(pack: BedPackId, themeId: string, state: MusicState): string {
  return pack === 'ace' ? aceBgmKey(themeId, state) : generatedBgmKey(themeId, state);
}

/**
 * Normalises a user-supplied server address.
 * Empty / "off" / "none" / "0" / "false" mean "generation disabled" (null).
 */
export function normalizeMusicServer(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const value = raw.trim();
  if (!value || /^(off|none|0|false|disabled)$/i.test(value)) return null;
  const withScheme = /^https?:\/\//i.test(value) ? value : `http://${value}`;
  return withScheme.replace(/\/+$/, '');
}

/** Reads one query parameter out of `location.search` ('' for `?mrt`, null when absent). */
export function readSearchParam(search: string | undefined, name: string): string | null {
  if (!search) return null;
  const query = search.startsWith('?') ? search.slice(1) : search;
  if (!query) return null;
  for (const chunk of query.split('&')) {
    if (!chunk) continue;
    const eq = chunk.indexOf('=');
    const key = decodeURIComponent(eq === -1 ? chunk : chunk.slice(0, eq));
    if (key !== name) continue;
    return eq === -1 ? '' : decodeURIComponent(chunk.slice(eq + 1));
  }
  return null;
}

/**
 * Resolves the music server address. Generation is **opt-in**, so a shipped build
 * never probes a local port on its own:
 *
 *   ?mrt=http://host:8787  → that server
 *   ?mrt / ?mrt=           → the local default (DEFAULT_MUSIC_SERVER)
 *   ?mrt=off               → disabled (also what you store to turn it back off)
 *   nothing + no stored    → disabled (procedural score only, no network at all)
 */
export function resolveMusicServer(search: string | undefined, stored: string | null | undefined): string | null {
  const fromQuery = readSearchParam(search, MUSIC_SERVER_PARAM);
  if (fromQuery !== null) {
    // Bare `?mrt` means “yes, use my local server” rather than “disable”.
    return fromQuery.trim() === '' ? DEFAULT_MUSIC_SERVER : normalizeMusicServer(fromQuery);
  }
  if (stored === null || stored === undefined || stored.trim() === '') return null;
  return normalizeMusicServer(stored);
}

/**
 * Source precedence for a zone theme + music state. Generated takes beat the
 * shipped content pack, which beats the procedural score.
 */
export function musicSourceFor(
  themeId: string,
  state: MusicState,
  has: (key: string) => boolean,
  pack: BedPackId = 'mrt',
): BgmSource {
  if (has(bedKeyForPack(pack, themeId, state))) return 'generated';
  if (has(externalBgmKey(themeId, state))) return 'external';
  return 'procedural';
}
