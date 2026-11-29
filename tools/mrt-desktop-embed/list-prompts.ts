/** Prints every prompt the game can compose, as JSON (dev-time input for style-token precomputation). */
import { ZONE_PROMPT_STYLES, composeMusicPrompt } from '../../src/systems/audio/MusicPromptComposer.ts';

const prompts = new Set<string>();
for (const theme of Object.keys(ZONE_PROMPT_STYLES)) {
  for (const state of ['explore', 'combat'] as const) {
    for (const progress of [0, 0.34, 0.67]) {
      for (const threat of ['low', 'medium', 'high'] as const) {
        const prompt = composeMusicPrompt({ theme, state, progress, threat });
        if (prompt) prompts.add(prompt.prompt);
      }
    }
  }
}
console.log(JSON.stringify([...prompts], null, 2));
