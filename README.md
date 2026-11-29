# Abyssfire (渊火)

Isometric ARPG web game with a DnD-inspired world, Diablo II-style loot system, and real-time auto-combat. Runs entirely in the browser — no server required.

**[Play Now](https://feuvan.github.io/abyssfire/)**

## Quick Start

```bash
npm install
npm run dev      # dev server at localhost:5173
npm run build    # production build to dist/
npm test         # Vitest suites (3,656 tests in 84 files)
npx tsc --noEmit # type check
```

Deployed to GitHub Pages via `.github/workflows/deploy.yml` — push to `main` auto-deploys.

## Features

### Classes & Combat
- **3 Playable Classes** — Warrior (15 skills), Mage (12), Rogue (13), three trees each with tiered unlocks and synergies
- **Real-time Combat** — Manual control or auto-battle with skill priority configuration
- **Status Effects** — Burn, Freeze, Poison, Bleed, Slow, Stun with visual indicators
- **Contact-frame hits** — damage lands on the attack animation's contact beat, with weighted hit-stop, flash, recoil and shake per hit type
- **Elite Monsters** — Random affix system (Fire Enhanced, Swift, Teleporting, etc.) with better drops

### World & Exploration
- **5 Zones** — Progress from Emerald Plains to the Abyss Rift (Lv.1–50) on 120×120 hand-authored tiles enhanced by the procedural map generator
- **Random Dungeons** — Procedural roguelike floors with scaling difficulty, bosses, and exclusive loot
- **Abyss Labyrinth (endgame)** — Endless tier ladder: 5–8 themed floors per run, a curse from floor 2, sealed exits behind a keeper, and 3 boons per floor
- **Fog of War** — Explore and uncover the map as you go
- **Random Events** — Ambushes, treasure caches, wandering merchants, rescue missions, environmental puzzles
- **Mini-bosses & Lore** — Zone-specific boss encounters with pre-fight dialogue and collectible lore objects
- **Story** — Prologue, chapter cards on every first visit, cutscenes, boss intros, epilogue and credits (see `docs/story.md`)

### Loot & Progression
- **Diablo II Loot** — Normal / Magic / Rare / Legendary / Set items with random affixes
- **Gem Socketing** — 5 gem types × 3 tiers (diamond up to tier 5 via the Ember Tower workshop), insertable into equipment sockets
- **Blacksmith forge** — Salvage, reforge, upgrade quality, punch sockets
- **Difficulty Modes** — Normal → Nightmare → Hell with scaling monster stats and rewards
- **Death penalty** — A soul echo holds 10–20% of carried gold where the hero fell; walk back to reclaim it
- **Achievements** — 12 trackable achievements with progress bars and stat/title rewards

### Companions
- **Mercenaries** — 5 hireable types (tank, melee DPS, ranged, healer, mage) with their own stats, equipment, and combat AI
- **Ley-beasts (灵兽)** — 8 combat companions met through story beats and side quests: they fight the hero's target with their own abilities, level 1–20, evolve at 10 (觉醒) and 20 (至尊), and grow a 0–5 bond

### Story & NPCs
- **Branching Dialogue** — NPC dialogue trees with player choices and outcomes
- **Quest Variety** — Kill, talk, collect (drop or gather), escort, defend, investigate, and craft-and-deliver quest types, with pick-one gear rewards
- **Ember Tower homestead (余烬之塔)** — A walkable zone whose wings unlock with each chapter finale: herb garden, ley-beast 月井, gem workshop, caravan expeditions, altar blessings and the shared stash

### Infrastructure
- **Persistent Saves** — IndexedDB via Dexie.js autosave slot with a v1→v2→v3 migration chain; every later field is optional so older saves load unchanged
- **Procedural art** — All characters, monsters, NPCs, terrain, props, VFX and icons are drawn at load time from cel-shaded rigs; any texture key can still be overridden by an external PNG
- **Audio** — 14 bar-aligned pre-generated BGM beds ship with the game (one per scene theme × explore/combat) over the Web Audio procedural score, plus synthesized SFX; an optional local [Magenta RealTime 2](docs/generated-bgm.md) sidecar (`?mrt`) can replace a bed live
- **Localisation** — zh-CN / en through `t()`, with tests that keep both locales in sync
- **A\* Pathfinding** — Binary heap-optimized for large maps
- **Resolution-independent** — 1280×720 logical pixels rendered at 1/1.5/2× (`RENDER_SCALE`) with matching camera zoom

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Engine | Phaser 3 (v3.90), TypeScript strict mode |
| Bundler | Vite |
| Storage | IndexedDB (Dexie.js) |
| Testing | Vitest (3,656 tests in 84 files) |
| Art | Procedural cel-shaded Canvas 2D rigs with per-zone palettes, external PNG override |
| Resolution | 1280×720 logical, isometric tiles 64×32, rendered at 1/1.5/2× |

## Controls

| Key | Action |
|-----|--------|
| `WASD` / Arrow Keys | Move |
| Left Click (hold) | Move / attack / interact — hold to keep walking |
| Right Click / `R` | Town portal (back to camp, or to the dungeon exit) |
| `1-6` | Use skills |
| `TAB` | Toggle auto-combat |
| `Q` | Cycle combat target |
| `SPACE` | Dodge |
| `I` | Inventory |
| `C` | Character stats |
| `K` | Skill tree |
| `J` | Quest log |
| `M` | Map |
| `H` | Homestead |
| `P` | Ley-beasts |
| `U` | Mercenary |
| `V` | Achievements |
| `O` | Audio settings |
| `ESC` | Return to main menu |

## Project Structure

```
src/
  scenes/         # BootScene, MenuScene, ZoneScene, UIScene (+ StoryScene)
  entities/       # Player, Monster, NPC
  systems/        # Combat, Loot, Inventory, Quest, Pathfinding, FogOfWar,
                  # MapGenerator, Homestead, Pets, Save, Audio, Achievement,
                  # Mercenary, Spirit, Dungeon/Abyss, EmberTower, Story, VFX…
  data/           # Classes (incl. skill trees), items, maps, monsters,
                  # quests, story script, pets, homestead, mini-bosses, lore
  graphics/       # Procedural rigs: sprites, terrain, VFX, icons
  ui/             # Panels and the procedural UI kit
  i18n/           # zh-CN / en locales
  rendering/      # Render scale / quality plumbing
  game/           # GameSession (systems owned by one playthrough)
  utils/          # EventBus, IsometricUtils, MathUtils
  __tests__/      # 84 Vitest suites
docs/             # Design, art direction, story bible, generated BGM
public/assets/    # External art and audio assets
```

## Docs

- [`docs/game-design.md`](docs/game-design.md) — systems, formulas, progression
- [`docs/story.md`](docs/story.md) — story bible (myth, chapters, writing rules)
- [`docs/art-direction.md`](docs/art-direction.md) — cel-shading rules and per-zone palettes
- [`docs/generated-bgm.md`](docs/generated-bgm.md) — shipped music beds and the optional local generator
- [`docs/homestead-pets.md`](docs/homestead-pets.md) — Ember Tower and ley-beast design
- [`CLAUDE.md`](CLAUDE.md) — architecture notes and conventions for contributors

## Credits

- **Tile Art** — [Isometric Landscape](https://kenney.nl/) by Kenney (CC0) · [License](public/assets/tiles/LICENSE-kenney-CC0.txt)
- **BGM** — 14 pre-generated beds from the local Magenta RealTime 2 pipeline (`npm run music:beds`), with CC0 / GPL fallbacks from [OpenGameArt.org](https://opengameart.org/) · [Full credits](public/assets/audio/bgm/CREDITS.md)

## License

All rights reserved.
