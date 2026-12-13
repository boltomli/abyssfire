/**
 * Builds the AudioManager → EventBus payload for “where is this music from”.
 *
 * Pure so the HUD badge rules (src/ui/generatedMusicHud.ts) and this mapping can
 * be tested without an AudioContext: the engine says which layer it is playing,
 * the bridge says what generation is up to, and this merges them.
 */

import type { MusicSourcePayload } from '../../utils/EventBus';
import type { GeneratedMusicStatus } from './GenerativeMusicBridge';
import type { BgmSource } from './generatedMusic';
import type { MusicState } from './types';

export interface MusicSourceInput {
  /** Layer the music engine is playing. */
  source: BgmSource;
  /** Theme id of that layer (null when silent). */
  theme: string | null;
  state: MusicState;
  /** Latest bridge status snapshot. */
  status: GeneratedMusicStatus;
  /**
   * The clip that is playing: a shipped bed's engine and prompt, or the live
   * take the bridge just installed. Null when the score plays.
   */
  bed?: { prompt: string | null; backend: string | null } | null;
}

/** Merges the engine's layer choice with the generator's lifecycle. */
export function buildMusicSourcePayload(input: MusicSourceInput): MusicSourcePayload {
  const { source, theme, state, status, bed } = input;
  return {
    source,
    theme: theme ?? status.theme ?? '',
    state,
    // While the generated layer plays, the prompt belongs to what is playing;
    // otherwise it describes the take being generated.
    prompt: bed?.prompt ?? status.prompt,
    backend: bed?.backend ?? status.backend,
    generation: status.state,
    server: status.server,
    note: status.note,
  };
}
