/**
 * Music scene registry — the single place that says which music a scene plays and,
 * for the generated-music pipeline, which English label it is generated from.
 *
 * Every scene the game can show must resolve here:
 *
 *   menu, emerald_plains, twilight_forest, anvil_mountains, scorching_desert,
 *   abyss_rift, ember_tower (homestead)   +   dungeon_floor_N (Abyss Labyrinth)
 *
 * A scene maps to one *theme*; the theme owns the procedural score (`ZONE_THEMES` /
 * `ZONE_SCORES`), the content-pack key (`bgm_{theme}_{state}`), the generated-take key
 * (`bgm_gen_{theme}_{state}`) and the generation label (`ZONE_PROMPT_STYLES`).
 *
 * Kept free of a MusicEngine import so MusicEngine can use it without a cycle;
 * `MusicSceneLabels.test.ts` crosses the two tables and fails if a scene has no
 * theme, no score, or no label.
 */

import { ZONE_PROMPT_STYLES } from './MusicPromptComposer';

/** Scenes with their own theme (the theme must exist in ZONE_THEMES / ZONE_SCORES). */
const DIRECT: Record<string, string> = {
  menu: 'menu',
  emerald_plains: 'emerald_plains',
  twilight_forest: 'twilight_forest',
  anvil_mountains: 'anvil_mountains',
  scorching_desert: 'scorching_desert',
  abyss_rift: 'abyss_rift',
  // The homestead stands on the plains but is its own, calmer scene.
  ember_tower: 'ember_tower',
};

/** Scene-id prefixes that share another theme (Abyss Labyrinth floors). */
const PREFIXES: ReadonlyArray<{ prefix: string; theme: string }> = [
  { prefix: 'dungeon_floor_', theme: 'abyss_rift' },
];

/** Every direct scene → theme mapping, for tests and tooling. */
export const SCENE_THEMES: Readonly<Record<string, string>> = { ...DIRECT };

/** Prefix rules, exposed so the style-token prep can enumerate labyrinth scenes. */
export const SCENE_THEME_PREFIXES = PREFIXES;

/** Zone id → music theme id, or null when the scene has no music. */
export function musicThemeId(zoneId: string | null | undefined): string | null {
  if (!zoneId) return null;
  const direct = DIRECT[zoneId];
  if (direct) return direct;
  for (const { prefix, theme } of PREFIXES) {
    if (zoneId.startsWith(prefix)) return theme;
  }
  return null;
}

/** Generation label for a scene (English, fed to MusicCoCa), or null when unknown. */
export function sceneMusicLabel(zoneId: string | null | undefined): string | null {
  const theme = musicThemeId(zoneId);
  return theme ? ZONE_PROMPT_STYLES[theme] ?? null : null;
}

/** Scenes that lack a theme or a generation label — empty in a healthy registry. */
export function unmappedScenes(sceneIds: readonly string[]): string[] {
  return sceneIds.filter((id) => !sceneMusicLabel(id));
}
