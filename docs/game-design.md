# Abyssfire Game Design Document

Cartoon-style isometric MUD web game. DnD-inspired world, Diablo II-style loot and classes, real-time auto-combat with manual skill override.

## Tech Stack

- **Engine**: Phaser 3 (v3.90) / Phaser 4 (upgrade when stable), TypeScript, Vite
- **Storage**: IndexedDB (Dexie.js)
- **State**: Custom EventBus + `GameSession` (systems owned by one playthrough)
- **UI**: Phaser scene objects drawn with the procedural UI kit (`src/ui/UiKit.ts`), one overlay `UIScene`
- **Art style**: cel-shaded cartoon, drawn procedurally at load time from rigs (external PNGs may override)
- **Tile size**: 64x32 isometric (fixed: the map generator, pathfinding and colliders all assume it)

### Framework Decision — Why Phaser (not Cocos/Pixi/etc.)

| | Phaser 3/4 | Cocos Creator | PixiJS | Excalibur.js |
|---|---|---|---|---|
| Type | Full game framework | Full engine + editor | Rendering library | TS game engine |
| Bundle | ~500 KB | ~1-2 MB | ~200 KB | ~300 KB |
| Isometric | Native tilemap (v3.50+) | TMX support | Manual only | Built-in IsometricMap |
| Physics | Arcade / Matter.js | Built-in | None | Built-in |
| Community | Largest (EN) | Smaller (EN), strong in CN | Large | Small (~2k stars) |
| Editor | Code-only | Visual scene/UI editor | Code-only | Code-only |
| Web focus | Primary | Secondary (multi-platform) | Primary | Primary |

**Decision: Stay with Phaser.** Reasons:
1. Project already built on Phaser 3 — migration cost outweighs any benefit
2. Phaser 4 is in RC phase (same API as v3, drop-in upgrade), adds WebGPU-ready "Beam" renderer
3. Native isometric tilemap support, largest English ecosystem
4. Art style is an asset concern, not a framework concern — Phaser renders cartoon sprites identically to pixel sprites
5. Cocos Creator's strengths (visual editor, WeChat mini-games, native mobile) are not relevant here
6. PixiJS would require building all game systems from scratch for no rendering gain

## World — Abyssfire (渊火)

The full story bible (myth, the Oathburner Ignaroth, the hero's brand and prophecy, five chapters, ending) lives in [`docs/story.md`](story.md). In short: the world was forged in the Abyssfire; the sixth sage Ignaroth broke the oath to recast it in the fire and was sealed beneath five seals; now the fire stirs, and the hero wakes in the ashes with a five-flame brand that both opens and closes the gate.

**Races** — Human / Elf / Dwarf / Half-Orc are planned; the game currently ships with one hero per class and no race selection (starting stats come from the class alone).

### Zones (difficulty progression)

| # | Zone | Theme | Level |
|---|------|-------|-------|
| 1 | Emerald Plains (翡翠平原) | Goblins, slimes | 1-10 |
| 2 | Twilight Forest (暮色森林) | Undead, werewolves | 10-20 |
| 3 | Anvil Mountains (铁砧山脉) | Dwarven ruins, gargoyles | 20-30 |
| 4 | Scorching Desert (灼热荒漠) | Fire elementals, sandworms | 30-40 |
| 5 | Abyss Rift (深渊裂谷) | Demons, final bosses | 40-50 |
| 6 | Abyss Labyrinth (深渊迷宫) | Roguelike tier ladder: themed floors, curses, sealed exits, run boons | Endgame |

## Classes

### Attributes

| Attr | Effect |
|------|--------|
| STR | Physical damage, carry weight |
| DEX | Dodge, crit rate, attack speed |
| VIT | HP, physical resistance |
| INT | Magic damage, spell resistance |
| SPI | Mana, mana regen |
| LCK | Drop rate, crit multiplier |

+5 attribute points per level, +1 skill point per level. Respec costs gold (scaling).

### Warrior (近战/坦克)

Primary: STR, VIT

- **Battle Master**: Whirlwind, Slam, Charge, Lethal Strike
- **Guardian**: Shield Wall, Taunt, Iron Fortress, Life Regen
- **Berserker**: Frenzy, Dual Wield Mastery, Bleed Strike, Unyielding

### Mage (远程AOE/控制)

Primary: INT, SPI

- **Fire**: Fireball, Meteor, Fire Wall, Combustion
- **Frost**: Ice Arrow, Blizzard, Ice Armor, Freeze
- **Arcane**: Teleport, Mana Shield, Chain Lightning, Arcane Torrent

### Rogue (高爆发/敏捷)

Primary: DEX, LCK

- **Assassination**: Backstab, Poison Blade, Death Mark, Vanish
- **Traps**: Poison Cloud, Explosive Trap, Slow Trap, Chain Trap
- **Marksmanship**: Multi Shot, Piercing Arrow, Poison Arrow, Arrow Rain

### Skill Rules

- 3 trees per class, 3 tiers per tree, skills max at Lv 20
- A higher tier needs points spent in the tree (see `SkillProgressionSystem`)
- Shipped counts: Warrior 15 skills (Combat Master / Guardian / Berserker), Mage 12 (Fire / Frost / Arcane), Rogue 13 (Assassination / Traps / Archery)

## Combat — Real-time + Auto-battle

- Auto-attack nearest target when in aggro range
- 6 skill slots (keys 1-6), unlocked by skill points
- Auto-battle (`TAB`): grabs the nearest monster inside its aggro range, paths into range and casts the first ready skill of the class order (`Player.autoSkillPriority`) while mana allows
- It keeps casting while the hero walks, but does not steal the target while a click-to-move path is being followed; skill keys and `Q` (cycle target) always work
- Potions are ground drops that heal on pickup; there is no auto-potion logic

### Damage Formulas

```
CritRate = DEX * 0.2 + LCK * 0.5 + skill/gear bonus        (cap 75)
Dodge    = (DEX + gear DEX) * 0.3                          (cap 30)
critMult = crit? 1.5 + LCK * 0.01 + gearCritDamage/100 : 1
base     = (baseDamage + STR|INT * 0.5 + gearFlat) * (1 + gear%)
raw      = (base * skillMult * synergy * critMult + elementalFlat) * outgoingMult
final    = max(1, raw - defense * 0.5) * (1 - damageReduction)
```

Physical skills scale on STR, magic on INT; `CombatSystem.calculateDamage()` is the single source of truth (gems, buffs, elite affixes and DoTs all pass through it).

### Status Effects

Burn (DoT fire), Freeze (2s stun), Poison (DoT + reduced healing), Bleed (DoT physical), Slow, Stun. `StatusEffectType` in `src/systems/StatusEffectSystem.ts` is the full list.

### Skill Animations (SkillEffectSystem)

Each skill has a unique particle/procedural animation via `SkillEffectSystem.play()`:

| Skill | Visual |
|-------|--------|
| Slash | Arc trail, white-to-bright afterimage |
| Whirlwind | Multi-layer rotating arcs + wind particles 360 deg |
| Shield Wall | Hexagonal energy shield + pulse |
| Fireball | Projectile flight + explosion ring + fire particles |
| Blizzard | Ice shards falling + ground frost spread |
| Meteor | Screen shake + fireball descent + shockwave |
| Ice Armor | Orbiting ice crystals |
| Chain Lightning | Zigzag arcs between targets + spark particles |
| Backstab | Blink afterimage + crossed blade flash |
| Poison Blade | Green mist particles on weapon |
| Multi Shot | Fan-shaped projectile trajectories |
| Vanish | Smoke bomb + sprite fade |
| Explosive Trap | Ground marker + fire explosion on trigger |
| Arrow Rain | Mass arrows descending + dust on impact |

All effects use Phaser built-in particles + Graphics + tweens. Particle textures (dots, squares, stars) generated in `BootScene.generateEffects()`. Skill VFX sprites can be supplemented with pre-made cartoon effect sheets from asset packs.

## Items (D2-style)

### Quality Tiers

| Quality | Color | Affixes | Notes |
|---------|-------|---------|-------|
| Normal | White | 0 | Base stats only |
| Magic | Blue | 1-2 | 1 prefix + 1 suffix |
| Rare | Yellow | 3-4 | Random affix combo |
| Legendary | Orange | Fixed | Unique procs + special effects |
| Set | Green | Fixed | Set bonus scaling with pieces |

### Affix System

- **Prefixes** (stat mods): Sharp +ATK, Sturdy +DEF, Swift +ASPD, ...
- **Suffixes** (effect mods): ...of Leech, ...of Fire, ...of Freezing, ...
- Affix tiers 1-5; higher tiers drop in harder zones

### Equipment Slots

Helmet, Armor, Gloves, Boots, Weapon (main + off-hand), Necklace, 2 Rings, Belt

### Consumables & Materials

- Potions (HP/MP, tiered), Antidotes
- Scrolls: Town Portal, Identify
- Gems: socket into gear for bonus stats
- Crafting materials: for Blacksmith upgrades

## Homestead (Ember Tower)

The homestead is a real zone, 余烬之塔 (`ember_tower`), opened by the first chapter finale. Wings unlock with the chapter finales, then upgrade with gold + embers. Full design: [`homestead-pets.md`](homestead-pets.md).

| Building | Function |
|----------|----------|
| Herb Garden (药草园) | Produces potions (and ley fruit) as you kill; harvest in the tower |
| 月井 (pet house) | Ley-beast rest/exp and the bond cap |
| 炉台 (gem workshop) | Combine 3 gems into the next tier; higher levels raise the cap |
| 商队驿站 (caravan post) | Mercenary exp bonus + send one ley-beast on a timed expedition |
| Warehouse | Extra storage slots (shared with the stash) |
| 心焰祭坛 (altar) | Spend embers for a timed blessing (also applies inside the labyrinth) |

### Pets — ley-beasts (灵兽)

Eight beasts with a role, passive and 1–2 abilities, acquired through story beats and side quests (not random drops). They are combat units: they follow the hero, attack the hero's target, level 1–20, evolve at 10 (觉醒) and 20 (至尊), and build a 0–5 bond. See `docs/homestead-pets.md`.

## Map System

### Procedural Generation (MapGenerator)

- Tile size: 64x32 isometric
- Map size: 120x120 tiles for the five story zones (the Ember Tower is a hand-authored 48x48 map)
- Map data defines fixed anchor points (camps, exits, spawn points, quest/lore positions); terrain is procedurally generated and then repaired around those anchors

**Generation pipeline** (`MapGenerator.generate`, seeded so a map always regenerates identically):
1. Fill with the theme's primary tile + scattered secondary tile for variety
2. Border walls, then theme wall/rock clusters (`wallDensity`, wall-blob walkers) as obstacles
3. 11×11 camp platforms with a palisade ring and a gate opening
4. Drunk-walk paths connecting camps ↔ camps, exits, `playerStart` and every spawn anchor
5. Water pools (lava in the Abyss): noise-edged blobs, smoothed with cellular automata, kept clear of camps, spawns, exits, NPCs, caller-supplied points (quest areas, lore, mini-bosses) and the carved paths
6. Clearings around spawns, exits, player start and field NPCs so nothing starts inside a wall
7. Collision grid, then decorations (clustered groves and open-ground cover, distance-culled)

**Performance**: viewport culling — only camera-visible tiles render, so a 120×120 map (14,400 tiles) costs the same
as the visible window; decorations are culled by distance too.

### Fog of War

Circle-based vision centered on player. Explored areas remain visible but dimmed. Unexplored areas fully obscured.

### Camps (Safe Zones)

No monster entry. NPCs: Blacksmith (repair/craft), Merchant (buy/sell), Warehouse Keeper, Quest NPCs.

### Pathfinding

A* on the isometric grid with a binary min-heap (`PathfindingSystem`), 8-way with corner checks. Click to move,
hold the button to keep walking toward the pointer (re-pathing as it moves). Auto-combat only picks a target when
the hero has none and is not following a click path.

## Controls

### Desktop

WASD / arrows to move, click (or hold) to pathfind. 1-6 skills, TAB auto-combat, Q cycle target, SPACE dodge,
R / right-click town portal. Panels: I=Inventory, K=Skills, M=Map, H=Homestead, C=Character, J=Quests,
P=Ley-beasts, U=Mercenary, V=Achievements, O=Audio. ESC returns to the menu.

### Mobile

Virtual joystick (bottom-left) plus a big lock-on/attack button in the bottom-right corner with the skills fanned around it (skills 1-4 on the inner ring, dodge + skills 5-6 on the outer ring). Panel buttons sit top-right, auto-combat / auto-loot / combat-log toggles top-left. Tap the map to pathfind; inventory items open a context menu (equip / use / discard) on the same tap as on desktop. Button sizes are CSS px so they stay finger-sized on any phone (`MobileControlsSystem`).

## HUD

- **Top-right**: zone plate (zone name, gold, embers) → minimap → quest tracker, stacked down the right edge
- **Bottom-center**: skill bar (6 slots) with auto-combat / auto-loot / inventory buttons, the class Spirit bar above it, and the exp bar along the bottom edge
- **Bottom-left / bottom-right**: HP and mana globes
- **Bottom-left, above the HP globe**: scrolling combat log (collapsible)
- **Toggle**: auto-battle button in the skill row (or `TAB`)

Popup panels: Inventory (grid), Character stats, Skill tree (3-branch visual), Shop, Blacksmith, Map, Homestead,
Ley-beasts, Mercenary, Quests, Achievements, Audio — one at a time (`UI_TOGGLE_PANEL`), keys in the Controls section.

## Save System (IndexedDB)

One autosave record (`id: 'autosave'`, autosaved on zone change and camp rest), migrated on load through a
version chain (v1 -> v2 -> v3). Every field added after v1 is optional, so older saves load unchanged; the shape
is defined in `SaveData` (`src/data/types.ts`) and compatibility rules are in `CLAUDE.md`.

```typescript
interface SaveData {
  id: string; version: number; timestamp: number; classId: string;
  player: { level; exp; gold; hp; maxHp; mana; maxMana; stats; freeStatPoints;
            freeSkillPoints; skillLevels; spirit?; tileCol; tileRow; currentMap };
  inventory: ItemInstance[]; equipment: Partial<Record<EquipSlot, ItemInstance>>; stash: ItemInstance[];
  quests: QuestProgress[]; exploration: Record<string, boolean[][]>;
  homestead: { buildings: Record<string, number> } & HomesteadSaveExtras; // embers, garden, expedition, blessing, towerReturn
  pets?: PetSaveData;            // ley-beasts; older saves migrate from homestead.pets
  achievements: Record<string, number>; settings: GameSettings;
  difficulty: 'normal' | 'nightmare' | 'hell'; completedDifficulties: string[];
  mercenary?: MercenarySaveData; dialogueState?; miniBossDialogueSeen?; loreCollected?;
  discoveredHiddenAreas?; storySeen?; soulEcho?; abyss?: { unlockedTier; bestTier; bestTimeMs? };
}
```

## Progression

- Levels are uncapped in code (the achievement ladder tops out at Lv 50, which is the practical goal)
- Polynomial XP curve: `level² * 3 + level * 25` per level
- +5 attribute points + 1 skill point per level
- Difficulty modes (post-clear): Normal -> Nightmare -> Hell

## Additional Systems

- **Death penalty**: a soul echo (`SoulEcho`) holds 10–20% of the carried gold (plus some exp on Nightmare/Hell) where the hero fell; walk back to reclaim it, and a second death there lets it fade. Free below level 5. Gear is not dropped.
- **Elite monsters**: Random map spawns with affixes ("Fire Enhanced", "Swift"), better drops
- **Achievements**: First kills, collection, exploration — grant titles and minor buffs
- **Combat log**: MUD-style scrolling text window for combat data, system messages, NPC dialogue
- **New player guide**: the Emerald Plains opening main line doubles as the tutorial — there is no separate tutorial system

## Art Direction — Stylized Cartoon

The pixel-art era is over: the game already ships the stylized-cartoon look described below, drawn
procedurally (`src/graphics/`, rules in [`art-direction.md`](art-direction.md)). The sections that follow are the
original style brief plus the asset-pack references used when hand-painted art is preferred.

### Style Guide

Shift from pixel art to **stylized cartoon / hand-painted** aesthetic. Think clean outlines, soft shading, vibrant color palettes — similar to Wakfu, Dofus, or MapleStory 2's isometric view. Characters and environments should feel warm and readable at small sizes.

Key principles:
- Consistent color temperature per zone (warm greens for Plains, cool purples for Forest, etc.)
- Clear silhouettes for characters and monsters at isometric scale
- Smooth anti-aliased edges (not pixel-snapped)
- UI elements match the cartoon tone (rounded corners, soft shadows, illustrated icons)

### Recommended Free Asset Packs (CC0 / CC-BY)

**Tiles & Environment:**
- Screaming Brain Studios — 300+ Overworld, 1800+ Wall, 1000+ Floor, 400+ Town isometric tiles (CC0, multiple sizes)
- Kenney Isometric Prototypes — floors, walls, objects, 8-dir character (CC0)
- "Tiny Tactics" series on itch.io — cartoon isometric tactical tiles (free)

**Characters & Monsters:**
- itch.io free isometric character packs (8-direction animated sprites)
- "Isometric Dungeon Crawler" by monogon — thousands of isometric sprites (itch.io)
- OpenGameArt medieval/fantasy character collections

**Browse:**
- https://opengameart.org/ (search: isometric, cartoon, tileset)
- https://itch.io/game-assets/free/genre-rpg/tag-isometric
- https://itch.io/game-assets/assets-cc0/tag-isometric
- https://kenney-assets.itch.io/

### Migration Notes (Pixel -> Cartoon) — done

Status: the cartoon pass shipped without changing the tile grid. The hero/monster/NPC/pet sheets are built
from cel-shaded rigs (`src/graphics/sprites/rig/`) with front (`se`) and back (`ne`) 3/4 views mirrored for the
other two directions; terrain, props, VFX, icons and the UI kit are procedural too, and any texture key can
still be overridden by an external PNG. Remaining knobs, if hand-painted art is preferred:

1. Drop spritesheets/PNGs into `public/assets/` — they override the procedural texture with the same key
2. Keep the 64x32 tile grid (the map generator, pathfinding and colliders all assume it)
3. Sheet overrides must match the procedural layout: `PLAYER_VIEWS` view-major frames, idle/walk/attack/cast/hurt
4. UI re-skinning happens in `src/ui/UiKit.ts` (every frame/button/slot is painted once into a texture)
5. Particles stay procedural (`src/graphics/vfx/`) but use soft, rounded shapes
6. `MapGenerator` stays procedural — it places tiles from whichever tileset is loaded
