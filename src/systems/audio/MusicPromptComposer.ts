/**
 * MusicPromptComposer — game state → Magenta RealTime 2 (MusicCoCa) text prompt.
 *
 * The docs/design.md rule is "translate progression into structured state, then map
 * that state onto music semantics": `phase` swaps the vocabulary, `progress` picks
 * the act wording, `threat` appends a colour word, and continuous values
 * (intensity, volume) never touch the prompt — they stay DSP-side.
 *
 * Pure on purpose: the same mapping is unit tested, and the HUD can show the exact
 * prompt the generator was asked for.
 */

import type { MusicState } from './types';

/** Zone theme → English style description ("scene" in docs/design.md §4.2). */
export const ZONE_PROMPT_STYLES: Record<string, string> = {
  emerald_plains: 'warm pastoral fantasy, gentle strings, soft flute and harp',
  twilight_forest: 'calm ambient forest, sparse piano, mysterious night air',
  anvil_mountains: 'epic dwarven forge, low brass, hammered anvil percussion',
  scorching_desert: 'exotic desert caravan, plucked oud, phrygian melodic line',
  abyss_rift: 'dark brooding abyss, dissonant strings, distant choir',
  // Homestead (余烬之塔): safe, domestic, embers rather than danger.
  ember_tower: 'cozy hearthside homestead, warm acoustic guitar, soft humming pad',
  menu: 'wistful solo piano, slow and quiet',
};

/** Music state → phase vocabulary. */
export const PHASE_PROMPT_STYLES: Record<MusicState, string> = {
  explore: 'exploration, no drums, spacious arrangement',
  combat: 'driving percussion, tense strings, battle music',
  victory: 'triumphant fanfare, bright brass, short',
};

/** Progress → act wording (thirds). */
export const STAGE_PROMPT_STYLES = [
  'understated opening',
  'building middle section',
  'climactic final section',
] as const;

/** Threat colours appended to the prompt. */
export const THREAT_PROMPT_STYLES = {
  low: '',
  medium: 'restless undertone',
  high: 'dark brooding undertone',
} as const;

/**
 * Clip length requested per state. Kept short on purpose: CPU generation runs at
 * RTF ≈ 6.5 (docs/design.md §8), so a 20 s take costs ≈ 130 s of compute and gets
 * crossfaded in when it lands. Victory is a pre-baked stinger, never generated.
 */
export const MUSIC_CLIP_SECONDS: Record<MusicState, number> = {
  explore: 20,
  combat: 16,
  victory: 0,
};

export type MusicThreat = keyof typeof THREAT_PROMPT_STYLES;

export interface MusicPromptState {
  /** Zone theme id (musicThemeId), e.g. `emerald_plains`. */
  theme: string;
  state: MusicState;
  /** 0..1 progression through the zone, drives the act wording. */
  progress?: number;
  threat?: MusicThreat;
}

export interface MusicPrompt {
  /** English prompt handed to `embed_style()`. */
  prompt: string;
  /** Clip length to ask the server for, in seconds (0 = never generate this state). */
  durationS: number;
  /** Stable identity of the take: same signature ⇒ the same music is wanted. */
  signature: string;
  theme: string;
  state: MusicState;
  /** Prompt fragments, in order, for the HUD tooltip / logs. */
  parts: string[];
}

/** Stage bucket for a 0..1 progress value. */
export function stageIndex(progress: number | undefined): number {
  if (!Number.isFinite(progress)) return 0;
  const clamped = Math.max(0, Math.min(1, progress as number));
  return Math.min(2, Math.floor(clamped * 3));
}

/**
 * Builds the take request for a zone theme + music state.
 * Returns null when the state must not be generated (victory stinger).
 */
export function composeMusicPrompt(state: MusicPromptState): MusicPrompt | null {
  const durationS = MUSIC_CLIP_SECONDS[state.state] ?? 0;
  if (durationS <= 0) return null;

  const zone = ZONE_PROMPT_STYLES[state.theme];
  if (!zone) return null;

  const stage = stageIndex(state.progress);
  const threat = state.threat ?? 'low';
  const parts = [zone, PHASE_PROMPT_STYLES[state.state], STAGE_PROMPT_STYLES[stage]];
  const colour = THREAT_PROMPT_STYLES[threat];
  if (colour) parts.push(colour);

  return {
    prompt: parts.join(', '),
    durationS,
    signature: `${state.theme}|${state.state}|${stage}|${threat}`,
    theme: state.theme,
    state: state.state,
    parts,
  };
}
