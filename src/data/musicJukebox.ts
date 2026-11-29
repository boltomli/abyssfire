/**
 * Jukebox playlist shown on the title screen (src/scenes/MenuScene.ts).
 *
 * Kept as plain data so it can be validated against the music scene registry
 * (src/systems/audio/musicScenes.ts) without importing Phaser: every track must
 * resolve to a scene that has a theme, a score and a generation label.
 */
import type { MusicState } from '../systems/audio/types';

export interface JukeboxTrack {
  /** i18n key of the track title. */
  titleKey: string;
  /** Scene id — anything `musicThemeId()` understands. */
  zoneId: string;
  state: MusicState;
  /** Displayed length in seconds (the procedural score has no fixed duration). */
  duration: number;
}

export const JUKEBOX_TRACKS: readonly JukeboxTrack[] = [
  { titleKey: 'menu.jukebox.track.menu', zoneId: 'menu', state: 'explore', duration: 120 },
  { titleKey: 'menu.jukebox.track.emerald_plains.explore', zoneId: 'emerald_plains', state: 'explore', duration: 180 },
  { titleKey: 'menu.jukebox.track.emerald_plains.combat', zoneId: 'emerald_plains', state: 'combat', duration: 150 },
  { titleKey: 'menu.jukebox.track.twilight_forest.explore', zoneId: 'twilight_forest', state: 'explore', duration: 210 },
  { titleKey: 'menu.jukebox.track.twilight_forest.combat', zoneId: 'twilight_forest', state: 'combat', duration: 150 },
  { titleKey: 'menu.jukebox.track.anvil_mountains.explore', zoneId: 'anvil_mountains', state: 'explore', duration: 180 },
  { titleKey: 'menu.jukebox.track.anvil_mountains.combat', zoneId: 'anvil_mountains', state: 'combat', duration: 150 },
  { titleKey: 'menu.jukebox.track.scorching_desert.explore', zoneId: 'scorching_desert', state: 'explore', duration: 180 },
  { titleKey: 'menu.jukebox.track.scorching_desert.combat', zoneId: 'scorching_desert', state: 'combat', duration: 150 },
  { titleKey: 'menu.jukebox.track.abyss_rift.explore', zoneId: 'abyss_rift', state: 'explore', duration: 210 },
  { titleKey: 'menu.jukebox.track.abyss_rift.combat', zoneId: 'abyss_rift', state: 'combat', duration: 180 },
  { titleKey: 'menu.jukebox.track.ember_tower.explore', zoneId: 'ember_tower', state: 'explore', duration: 150 },
];
