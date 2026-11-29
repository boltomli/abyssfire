/**
 * Prints every prompt the game can compose, as JSON — dev-time input for
 * `prepare_style_tokens.py` (MusicCoCa → style tokens).
 *
 * Enumerated from the label table, so a new scene shows up here automatically
 * (`MusicSceneLabels.test.ts` enforces that every scene has a table entry).
 * Run with plain `node` (type stripping), hence the explicit `.ts` import.
 */
import { ZONE_PROMPT_STYLES, composeMusicPrompt } from '../../src/systems/audio/MusicPromptComposer.ts';

const prompts = new Set<string>();

for (const themeId of Object.keys(ZONE_PROMPT_STYLES)) {
  for (const state of ['explore', 'combat'] as const) {
    for (const progress of [0, 0.34, 0.67]) {
      for (const threat of ['low', 'medium', 'high'] as const) {
        const prompt = composeMusicPrompt({ theme: themeId, state, progress, threat });
        if (prompt) prompts.add(prompt.prompt);
      }
    }
  }
}

console.log(JSON.stringify([...prompts], null, 2));
