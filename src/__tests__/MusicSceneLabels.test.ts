/**
 * Guards the music scene registry: every scene the game can show must have a theme,
 * a procedural score and a generation label, so the generated-music pipeline can
 * render something usable for it.
 *
 * Add a zone without touching `musicScenes.ts` / `ZONE_PROMPT_STYLES` and this fails.
 */
import { describe, expect, it } from 'vitest';
import { AllMaps, MapOrder } from '../data/maps';
import { musicThemeId, SCENE_THEMES, SCENE_THEME_PREFIXES, sceneMusicLabel, unmappedScenes } from '../systems/audio/musicScenes';
import { ZONE_PROMPT_STYLES, composeMusicPrompt } from '../systems/audio/MusicPromptComposer';
import { ZONE_SCORES, ZONE_THEMES } from '../systems/audio/MusicEngine';
import { JUKEBOX_TRACKS } from '../data/musicJukebox';

/** Every scene id the game can ask music for. */
function allSceneIds(): string[] {
  const ids = new Set<string>(['menu', ...Object.keys(AllMaps), ...MapOrder]);
  // Abyss Labyrinth floors are `dungeon_floor_<n>` and share the rift theme.
  for (const n of [1, 2, 5, 8]) ids.add(`dungeon_floor_${n}`);
  return [...ids];
}

describe('every scene has a usable music label', () => {
  it('enumerates the scenes the game can enter', () => {
    const ids = allSceneIds();
    expect(ids).toContain('menu');
    expect(ids).toContain('ember_tower');
    for (const zoneId of MapOrder) expect(ids).toContain(zoneId);
    expect(ids.length).toBeGreaterThanOrEqual(8);
  });

  it('maps every scene to a theme that has a theme, a score and a label', () => {
    const missing: string[] = [];
    for (const sceneId of allSceneIds()) {
      const theme = musicThemeId(sceneId);
      if (!theme) { missing.push(`${sceneId}: no theme`); continue; }
      if (!ZONE_THEMES[theme]) missing.push(`${sceneId}: theme ${theme} missing from ZONE_THEMES`);
      if (!ZONE_SCORES[theme]) missing.push(`${sceneId}: theme ${theme} missing from ZONE_SCORES`);
      if (!ZONE_PROMPT_STYLES[theme]) missing.push(`${sceneId}: theme ${theme} missing a prompt label`);
      if (!sceneMusicLabel(sceneId)) missing.push(`${sceneId}: no scene label`);
    }
    expect(missing).toEqual([]);
  });

  it('has no unused theme: each declared theme belongs to a scene', () => {
    const used = new Set(Object.values(SCENE_THEMES));
    const unusedThemes = Object.keys(ZONE_THEMES).filter((theme) => !used.has(theme));
    expect(unusedThemes).toEqual([]);
  });

  it('keeps the label and score tables aligned with the theme table', () => {
    const themes = Object.keys(ZONE_THEMES).sort();
    expect(Object.keys(ZONE_SCORES).sort()).toEqual(themes);
    expect(Object.keys(ZONE_PROMPT_STYLES).sort()).toEqual(themes);
  });

  it('composes a non-empty prompt for every scene and state', () => {
    for (const sceneId of allSceneIds()) {
      for (const state of ['explore', 'combat'] as const) {
        for (const progress of [0, 0.5, 1]) {
          const prompt = composeMusicPrompt({ theme: musicThemeId(sceneId)!, state, progress });
          expect(prompt, `${sceneId}/${state}`).not.toBeNull();
          expect(prompt!.prompt.length).toBeGreaterThan(20);
          expect(prompt!.prompt).not.toMatch(/[\u4e00-\u9fff]/); // English for MusicCoCa
          expect(prompt!.durationS).toBeGreaterThan(0);
        }
      }
      // Victory is a baked stinger, never generated — for every scene alike.
      expect(composeMusicPrompt({ theme: musicThemeId(sceneId)!, state: 'victory' })).toBeNull();
    }
  });

  it('reports unmapped scenes (guard used by tooling)', () => {
    expect(unmappedScenes(['emerald_plains', 'ember_tower', 'dungeon_floor_3'])).toEqual([]);
    expect(unmappedScenes(['no_such_zone'])).toEqual(['no_such_zone']);
  });

  it('covers every jukebox track and every prefix rule', () => {
    for (const track of JUKEBOX_TRACKS) {
      expect(musicThemeId(track.zoneId), track.zoneId).toBeTruthy();
      expect(ZONE_PROMPT_STYLES[musicThemeId(track.zoneId)!], track.zoneId).toBeTruthy();
    }
    for (const { prefix, theme } of SCENE_THEME_PREFIXES) {
      expect(musicThemeId(`${prefix}7`)).toBe(theme);
      expect(ZONE_PROMPT_STYLES[theme]).toBeTruthy();
    }
  });
});
