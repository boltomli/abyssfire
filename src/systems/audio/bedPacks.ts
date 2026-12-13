/**
 * Bed packs — the shipped generated-music packs the player can choose between.
 *
 * A *pack* is a folder of pre-rendered, beat-aligned clips plus the manifest
 * that describes them:
 *
 *   public/assets/audio/bgm_gen/       Magenta RealTime 2 (the default pack)
 *   public/assets/audio/bgm_gen_ace/   ACE Music V1 Flash
 *
 * Both packs are built ahead of time (see docs/generated-bgm.md), so the game
 * plays them offline with no model and no network. The player picks one in the
 * audio panel; the choice is remembered and can be forced with a query
 * parameter:
 *
 *   ?bgm=ace      use the ACE Music pack
 *   ?bgm=mrt      use the shipped Magenta RealTime pack (the default)
 *
 * The pack decides which AudioLoader namespace the clips live in
 * (bgm_gen_* vs bgm_gen_ace_*), so switching packs never mixes two beds of the
 * same scene — and a live sidecar take replaces the bed of the selected pack.
 */

import { readSearchParam, type BedPackId } from './generatedMusic';
import type { BedManifest } from './bgmBeds';

export interface BedPack {
  id: BedPackId;
  /** Folder under public/assets/audio that holds the pack. */
  dir: string;
  /** Engine that produced the pack (shown in the HUD badge). */
  engine: string;
  /** i18n key for the pack name in the audio panel. */
  labelKey: string;
}

/** The packs the game ships. */
export const BED_PACKS: Record<BedPackId, BedPack> = {
  mrt: {
    id: 'mrt',
    dir: 'bgm_gen',
    engine: 'onnx-mrt2_small',
    labelKey: 'ui.audio.bgmSourceMrt',
  },
  ace: {
    id: 'ace',
    dir: 'bgm_gen_ace',
    engine: 'ace-music-v1-flash',
    labelKey: 'ui.audio.bgmSourceAce',
  },
};

/** Pack used when the player has not chosen one. */
export const DEFAULT_BED_PACK: BedPackId = 'mrt';

/** Query parameter that overrides the stored choice: `?bgm=ace`. */
export const BED_PACK_PARAM = 'bgm';

/** localStorage key that persists the choice. */
export const BED_PACK_STORAGE_KEY = 'abyssfire_bgm_pack';

/** Normalises a user-supplied pack name; null when it names no pack. */
export function normalizeBedPack(raw: string | null | undefined): BedPackId | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (value === 'mrt' || value === 'ace') return value;
  return null;
}

/**
 * Resolves the pack: a named pack in the query string wins, then the stored
 * value, then the default. A query value that names no pack is ignored, so a
 * typo never throws away the player's choice.
 */
export function resolveBedPack(search: string | undefined, stored: string | null | undefined): BedPackId {
  const fromQuery = normalizeBedPack(readSearchParam(search, BED_PACK_PARAM));
  if (fromQuery) return fromQuery;
  return normalizeBedPack(stored) ?? DEFAULT_BED_PACK;
}

/**
 * The pack's manifest, as injected by the build (vite.config.ts).
 * Null when the pack was never built.
 */
export function bedPackManifest(pack: BedPackId): BedManifest | null {
  try {
    if (pack === 'ace') {
      const injected = typeof __BGM_GEN_BEDS_ACE__ === 'undefined' ? undefined : __BGM_GEN_BEDS_ACE__;
      return injected?.clips ? injected : null;
    }
    const injected = typeof __BGM_GEN_BEDS__ === 'undefined' ? undefined : __BGM_GEN_BEDS__;
    return injected?.clips ? injected : null;
  } catch {
    return null;
  }
}

/** True when the pack has clips to play (it was built). */
export function bedPackAvailable(pack: BedPackId): boolean {
  const manifest = bedPackManifest(pack);
  return Boolean(manifest && Object.keys(manifest.clips ?? {}).length > 0);
}
