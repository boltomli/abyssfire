/**
 * Badge state for the “this music is being generated” corner chip.
 *
 * Kept free of Phaser so the rules can be unit tested: the badge is *live* only
 * when the layer actually playing came out of the generator, and *generating*
 * while the music server is still working on the take for the current state.
 * Anything else (procedural score, shipped content pack, no server) hides it —
 * the badge must never claim generated music that is not playing.
 */

import type { MusicSourcePayload } from '../utils/EventBus';

export type BadgeMode = 'hidden' | 'generating' | 'live';

export interface BadgeView {
  mode: BadgeMode;
  /** i18n key of the chip label. */
  labelKey: string;
  /** Accent colour for the chip frame / dot. */
  accent: number;
  alpha: number;
}

const HIDDEN: BadgeView = {
  mode: 'hidden',
  labelKey: 'ui.hud.generatedMusic',
  accent: 0x6ad0ff,
  alpha: 0,
};

const LIVE: BadgeView = {
  mode: 'live',
  labelKey: 'ui.hud.generatedMusic',
  accent: 0x6ad0ff,
  alpha: 1,
};

/** The ACE Music pack gets its own chip, so the engine is visible at a glance. */
const LIVE_ACE: BadgeView = {
  mode: 'live',
  labelKey: 'ui.hud.generatedMusicAce',
  accent: 0x8ad0a0,
  alpha: 1,
};

const GENERATING: BadgeView = {
  mode: 'generating',
  labelKey: 'ui.hud.generatedMusicGenerating',
  accent: 0x8a8378,
  alpha: 0.8,
};

/** Maps an AudioManager payload onto the chip's visual state. */
export function badgeViewFor(payload: MusicSourcePayload | null | undefined): BadgeView {
  if (!payload) return HIDDEN;
  if (payload.source === 'generated') {
    return payload.backend?.toLowerCase().includes('ace') ? LIVE_ACE : LIVE;
  }
  if (payload.generation === 'queued') return GENERATING;
  return HIDDEN;
}

/** True when the payload describes the same chip as `previous` (no re-render needed). */
export function badgeSignature(payload: MusicSourcePayload | null | undefined): string {
  const view = badgeViewFor(payload);
  return view.mode;
}
