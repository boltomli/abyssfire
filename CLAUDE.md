# Abyssfire (渊火)

Isometric ARPG web game with DnD-style world, Diablo II loot system, real-time auto-combat. Built with Phaser 3, TypeScript, Vite. Runs entirely in the browser — no server.

## Quick Start

```bash
npm install
npm run dev      # dev server at localhost:5173
npm run build    # production build to dist/
npm test         # Vitest suites (84 files)
npx tsc --noEmit # type check
```

Deployed to GitHub Pages via `.github/workflows/deploy.yml` — push to `main` auto-deploys.

## Tech Stack

- **Engine**: Phaser 3 (v3.90), TypeScript, Vite
- **Storage**: IndexedDB via Dexie.js (saves, stash)
- **State**: Custom EventBus pub/sub + direct references
- **Art**: Procedurally generated cel-shaded sprites/terrain/VFX/icons, with external PNG override per texture key
- **Resolution**: 1280x720 logical, isometric tiles 64x32. The canvas renders at `RENDER_SCALE` (1 / 1.5 / 2 × by window size, device pixel ratio and render quality; `?res=` overrides) with every camera zoomed to match, so code stays in logical pixels: screen-fixed scenes call `applyScreenCamera`, the zone camera is `ZONE_CAMERA_ZOOM × RENDER_SCALE`, and raw pointer coordinates in UI code go through `/ RENDER_SCALE` (`logicalPointer`). Text is rasterised at the matching resolution (`installTextResolution`)

## Project Structure

```
src/
  main.ts              # Phaser Game bootstrap
  config.ts            # Game constants (tile size, resolution)
  scenes/
    BootScene.ts       # Asset loading + procedural texture generation
    MenuScene.ts       # Title screen, class selection, resume autosave
    ZoneScene.ts       # Main game scene (map, entities, combat loop)
    UIScene.ts         # HUD overlay (HP/MP bars, skill bar, panels)
    StoryScene.ts      # Cutscenes, chapter cards, whispers, credits
  entities/
    Player.ts          # Player state, stats, movement, class data
    Monster.ts         # Monster entity, AI, aggro, drops
    NPC.ts             # Non-player characters (shops, quests, dialogue)
  systems/
    CombatSystem.ts    # Damage calc, auto-attack, skill execution
    HitFeedback.ts     # Hit classification + hit-stop/flash/recoil/shake
    LootSystem.ts      # Item generation, affixes, quality tiers (D2-style)
    CraftingSystem.ts  # Blacksmith: salvage, reforge, quality, sockets
    InventorySystem.ts # Equipment, inventory grid, stat bonuses
    QuestSystem.ts     # Quest tracking, objectives, rewards
    PathfindingSystem.ts # A* pathfinding on isometric grid
    FogOfWarSystem.ts  # Vision radius, explored/unexplored state
    MapGenerator.ts    # Procedural terrain: seeded noise, wall clusters, drunk-walk paths, cellular-automata water
    HomesteadSystem.ts # Ember Tower buildings, embers, garden, expeditions
    EmberTower.ts      # In-world tower props, portal, harvest/upgrade actions
    PetSystem.ts       # Ley-beasts: levels, bond, evolution (pure state)
    PetCompanion.ts    # Ley-beast runtime: follow, fight, abilities
    SpiritSystem.ts    # Class Spirit meter / Resonance
    MercenarySystem.ts # Hireable companions
    DungeonSystem.ts   # Sub-dungeons + Abyss Labyrinth runs (tiers, curses, boons)
    StoryDirector.ts   # Story beat queue + cinematic lock
    SaveSystem.ts      # IndexedDB persistence via Dexie + migrations
    AudioManager.ts / audio/ # BGM layers, generated beds, SFX
    AchievementSystem.ts # Achievement tracking
    SkillEffectSystem.ts / VFXManager.ts # Skill VFX, impacts, camera shake
  data/
    classes/           # Warrior, Mage, Rogue definitions incl. skill trees
    items/             # Item bases, affixes, sets
    maps/              # Zone map data (tile grids, spawns, exits, NPCs)
    monsters/          # Monster definitions per zone
    quests/            # Quest definitions
    story/             # Story script + trigger types
    pets.ts, homestead.ts, npcs.ts, dialogueTrees.ts, abyssRun.ts,
    miniBosses.ts, loreCollectibles.ts, dungeonData.ts, subDungeons.ts
    types.ts           # Shared type definitions (incl. SaveData)
  graphics/
    sprites/           # Rig-based character/monster/NPC/pet sheets
    terrain/ props/ vfx/ icons/ # Zone terrain, props, pooled VFX, icons
  ui/                  # HUD panels + procedural UI kit (UiKit.ts)
  i18n/                # locales (zh-CN, en) + t()
  rendering/           # RENDER_SCALE / render quality plumbing
  game/GameSession.ts  # Per-playthrough systems (inventory, pets, story…)
  utils/
    EventBus.ts        # Typed event system (GameEvents enum)
    IsometricUtils.ts  # Screen <-> tile coordinate conversion
    MathUtils.ts       # Distance, random, clamping helpers
docs/
  game-design.md       # Full game design document
  story.md, art-direction.md, generated-bgm.md, homestead-pets.md
public/                # Static assets served by Vite
  assets/              # External art + audio assets (override texture keys)
```

## Architecture Patterns

### Scene Flow
`BootScene` (load assets + generate textures) -> `MenuScene` (class select / load save) -> `ZoneScene` + `UIScene` (gameplay). `UIScene` runs as a parallel overlay scene on top of `ZoneScene`.

### Entity System
Not a formal ECS. Entities (`Player`, `Monster`, `NPC`) are Phaser GameObjects managed by `ZoneScene`. Systems operate on entities directly.

### EventBus
Central pub/sub for decoupled communication. Events defined in `GameEvents` enum (`src/utils/EventBus.ts`). Used for: combat log, UI updates, skill clicks, shop/dialogue triggers, zone transitions.

### Asset Pipeline
1. `BootScene.preload()` attempts to load external PNGs from `assets/` directories
2. `loaderror` handler silently catches missing files
3. `BootScene.create()` generates procedural textures for any key that doesn't exist yet
4. Result: external art is used when present, procedural fallback otherwise

### Map Data
Each zone (`src/data/maps/`) defines: tile grid, spawn points, NPC positions, exits, decorations. `MapGenerator` can procedurally enhance maps. Tiles: 0=grass, 1=dirt, 2=stone, 3=water, 4=wall, 5=camp.

### Combat Feel (hit timing & feedback)
- Damage lands on the animation's **contact beat**, not at input time: `CharacterAnimator.playAttack()` / `playCast()` return the ms until the blow connects / the spell releases (derived from the sheet's attack frames via `AnimConfig.attackContact`), and `ZoneScene` resolves the hit in a `time.delayedCall`. Projectile skills and ranged monsters apply damage on arrival (`SkillEffectSystem.getProjectileTravelMs`).
- `src/systems/HitFeedback.ts` classifies every hit (`tick`/`light`/`normal`/`heavy`/`crit`/`kill`) and `HIT_PROFILES` drives hit-stop, white flash, recoil, shake and the `VFXManager.impactBurst` — tune feel there, not per call site.
- `Monster.takeDamage(amount, fromX, fromY, { isCrit, isTick })` plays the target-side reaction and returns the weight; pass `isTick` for DoTs.
- Generated sprite sheets wrap into a grid ≤ 4096px (`computeSheetGrid`) — never emit a single-row strip wider than that.

### Quests
- Data: `src/data/quests/all_quests.ts`; the giver is whichever NPC lists the quest in `npcs.ts` (exactly one, standing in the quest's zone — enforced by `QuestContent.test.ts`, which also checks every kill/talk/collect target exists there).
- Collect / craft_collect objectives need a `source`: `drop` (specific monsters + chance) or `gather` (an area + node count; spots are resolved deterministically on walkable tiles). `itemKind` picks the icon from `src/graphics/icons/QuestItemIcons.ts`.
- `QuestWorld` (created by `ZoneScene`) owns gather nodes, quest-item pickups and the guide arrow; `QuestGuide.computeGuideTarget` decides where the arrow points (tracked quest → nearest target of its first unfinished objective, or the giver once complete).
- Turn-in goes through `ZoneScene.turnInQuest(id, choiceIndex)`; `rewards.choices` generates class-appropriate pick-one gear (`QuestRewards.ts`).
- NPC lines per quest live in `src/i18n/locales/questStory.ts` (`data.quest.<id>.offer` / `.complete`).

### Story
- Story bible: `docs/story.md`. Script data: `src/data/story/script.ts` (prologue/epilogue/credits sequences, chapter cards, cutscenes, boss intros, triggers) typed by `src/data/story/types.ts`; all text is i18n keys in `src/i18n/locales/story.ts`.
- `StoryDirector` (created by `ZoneScene`) queues beats — prologue on a new game, a chapter card on each zone's first visit, cutscenes on main-quest turn-ins / the final boss kill, boss intros when a named boss comes within 9 tiles, then epilogue + credits — and freezes the world while one plays (`cinematic`). `StoryScene` renders them (letterbox, portraits, whispers, title cards). Seen beats persist in the save (`storySeen`).
- `StoryScript.test.ts` checks every key exists in zh-CN and en, every trigger/boss intro resolves, and cutscene speakers stand in the zone where the cutscene plays.

### Abyss Labyrinth (Zone 6 endgame)
- Portal in Abyss Rift → tier picker (`DUNGEON_TIER_PICK` / `DUNGEON_TIER_CHOSEN`). Tiers are an endless ladder: clearing tier N unlocks N+1; the record (`GameSession.abyss`, saved as `SaveData.abyss`) keeps the best tier and fastest clear.
- `DungeonSystem` (pure) builds a run: 5–8 floors, each a `FLOOR_THEMES` memory (crypt/forge/tomb, boss floor always the rift) painted with that zone's terrain and monsters raised to the tier's level (`raiseToLevel`), random size and orientation (`floorLayout`), a curse from floor 2 (`CURSES`: stat multipliers, elites, gloom, regeneration, volatile corpses; each adds loot quality/MF).
- Each floor's exit is sealed until its keeper dies (`sealKeeper`: a themed gatekeeper, the mid-boss, or 卡萨诺尔 on the boss floor). Stepping on the open exit offers 3 boons (`BOONS` in `src/data/abyssRun.ts`, `rollBoonOffer`); boons are `Partial<EquipStats>` merged in `ZoneScene.getEquipStats` for the run. Labyrinth monsters never respawn.
- UI (`src/ui/AbyssRunUI.ts`) only talks through the EventBus contract at the end of `EventBus.ts` (tier picker, boon cards, run HUD, run summary). The summary is emitted after returning to the rift.


### Generated BGM (Magenta RealTime 2 demo)
- Layer precedence in `MusicEngine`: generated take (`bgm_gen_{theme}_{state}`) → shipped content pack (`bgm_{theme}_{state}`) → procedural score. `getSource()` / `getThemeId()` feed the HUD badge; labyrinth floors share the rift theme (`musicThemeId`).
- **Shipped beds are the default**: `public/assets/audio/bgm_gen/` holds 14 pre-generated, bar-aligned ~60 s Ogg/Opus clips (one per scene theme × explore/combat) plus a `manifest.json` beat map (bpm/bars/loopStart/loopEnd). `npm run music:beds` regenerates the pack. AudioManager decodes them into the same `bgm_gen_{theme}_{state}` keys a live sidecar take uses, so the pack plays offline with no `?mrt`, the HUD badge stays truthful, and a fresh take simply replaces it. `MusicEngine._buildGeneratedBed` loops on the manifest's loop points (skips Opus padding, seam on a downbeat) and layers a slow filter sweep + detuned half-loop copy so a long session keeps evolving. `BgmBeds.test.ts` + `npm run smoke:dist` guard coverage, beat alignment and real decode.
- `GenerativeMusicBridge` (owned by `AudioManager`) asks the optional local sidecar for one take per zone theme + music state: `npm run music-server` (instant demo synth) or `npm run music-server:mrt` (real model, warm worker). Generation is **opt-in and off in shipped builds**: no `?mrt` (and no stored `abyssfire_music_server`) ⇒ zero requests, procedural score only; `?mrt` uses `http://127.0.0.1:8787`, `?mrt=http://host:8787` points elsewhere, `?mrt=off` forces it off.
- **Second generator: ACE Music V1 Flash** (branch `local/lan-entry`), same three steps — long themes first, streaming later. `tools/ace-music-beds/` holds the client (`aceClient.mjs`: sessions/events/wav/pcm), the shared theme table (`themes.json`, checked against the music registry by `AceBeds.test.ts`) and the bed builder (`npm run music:beds:ace` → `public/assets/audio/bgm_gen_ace/`, **the pack is built and shipped**: 14 clips, 60 s, bar-aligned). The sidecar gained an `ace` backend (`npm run music-server:ace`, `ACE_URL`/`ACE_PASSWORD`/`ACE_INSECURE`/`ACE_BUDGET_MS`); the LAN entry's password cookie and self-signed cert are handled by the client. **One complete generation is capped at 3 minutes** (the take is stopped at the budget and the partial render is kept, trimmed to whole bars); streaming has no cap.
- **The player picks the pack** (`src/systems/audio/bedPacks.ts`): `mrt` (default, `bgm_gen_*`) or `ace` (`bgm_gen_ace_*`) — the audio panel (O) or `?bgm=ace` (stored in `abyssfire_bgm_pack`). Only the selected pack is decoded (a 60 s stereo bed is ~23 MB), and a live sidecar take lands in the selected pack's namespace, replacing its bed.
- **Built-in ACE orchestration (M3)**: `tools/ace-music-beds/aceService.mjs` drives the official `acemusic` CLI (`locate/ps/service start|stop/hardware/download`) — the game never re-implements the installer. The sidecar exposes `/ace/{status,hardware,start,stop,download}` and auto-starts the service when `ACE_URL` is local; the audio panel shows the state plus 启动/停止/权重 buttons (`src/systems/audio/aceService.ts`). `src-tauri/src/lib.rs` starts the staged Node sidecar (`npm run music:pkg:ace` → `tools/ace-desktop-embed/`, bundled via `tauri.ace.conf.json`), injects `abyssfire_music_server`/`abyssfire_bgm_pack` and releases the service on exit. The 13 GB of weights are **not** bundled — `acemusic download` fetches them on first use.
- CPU RTF ≈ 6.5, so this is "pre-generated/procedural keeps playing, generated take takes over on a crossfade" — never block on music. Every failure (no server, timeout, decode error) leaves the procedural score playing.
- Scene → theme → label lives in one registry, `src/systems/audio/musicScenes.ts` (`musicThemeId`, `SCENE_THEMES`, prefix rules for `dungeon_floor_*`); every scene (5 zones + `menu` + `ember_tower` + labyrinth floors) must have a theme, a score and a label — `MusicSceneLabels.test.ts` fails otherwise. Add a zone → add its row and a `ZONE_PROMPT_STYLES` entry.
- Prompts come from `MusicPromptComposer` (pure: theme × state × act × threat). The corner chip (`ui/GeneratedMusicBadge`) is driven by the `MUSIC_SOURCE` event and shows only while the *playing* layer is generated (dim chip while a take is still rendering).
- Desktop build: `tools/mrt-desktop-embed` packages an offline ONNX Runtime sidecar (PyInstaller, fp16 weights, precomputed style tokens, ~813 MB, all gitignored) that speaks the same HTTP contract; `src-tauri/src/lib.rs` starts it when present and kills it on exit, `tauri.sidecar.conf.json` is an opt-in bundle overlay. CPU RTF ≈ 5, so a take renders a ~5 s core and `musical_extend.py` fills the rest with 4–8 varied, seamlessly-looped repeats (20 s take ≈ 32 s wall, effective RTF 1.6). While a new take renders, `MusicEngine` keeps looping the theme's existing take through a slowly opening filter plus a detuned half-buffer offset layer instead of dropping back to the procedural score.
- Details, acceptance list and upstream [mrt-toolkit](https://github.com/boltomli/mrt-toolkit) feedback: `docs/generated-bgm.md`; sidecar contract: `tools/mrt-music-server/README.md`.

### Ember Tower (余烬之塔, homestead)
- Design: `docs/homestead-pets.md`. Zone `ember_tower` (`src/data/maps/ember_tower.ts`, hand-authored 48×48, no monsters, not in `MapOrder`): the tower, wing plots (`TOWER_PLOTS`), pet meadow, stash camp, return portal. Opens once 篝火营地 (`TOWER_UNLOCK_QUEST`) is turned in.
- Data (`src/data/homestead.ts`, pure): `BUILDINGS` (gold + ember costs; `unlockQuest` = the chapter finale that sends that wing's ally, altar = 以渊为引; warehouse always open), garden yields, gem combining (3 → 1, max tier by forge level), `EXPEDITION_OPTIONS`, `BLESSINGS`.
- State: `HomesteadSystem` (building levels, bonuses, upgrades) owns `tower: HomesteadTower` (embers, story unlocks via `syncUnlocks(turnedInQuests)` — a newly unlocked wing starts at Lv1 — garden stock, one pet expedition, altar blessing, `towerReturn`). Saved flat inside `SaveData.homestead` (all optional → old saves load with defaults).
- World: `EmberTower` (created by `ZoneScene` per zone) draws an 归炉 hearthstone by each camp or, in the tower, the stage props (`decor_tower_<id>_<0|1|2>`, fallbacks until the art exists), meadow pets and the portal; it also runs the actions (harvest, combine, expedition, blessing, upgrade), embers from kills (`embersForKill`) and quest turn-ins (`rewards.embers`), and ticks timers. Blessing stats merge in `ZoneScene.getEquipStats`; entering the tower ends the blessing.
- UI: `src/ui/HomesteadPanel.ts` (pages buildings / garden / workshop / caravan / altar; actions that need the wing only work in the tower). Tower allies (`tower_*` NPCs, `spriteId` borrows their chapter selves' look) open their page. Strings: `src/i18n/locales/homestead.ts`.
- Story: finale cutscenes end with the ally heading to the tower; `cs_tower_home` (`zone_entered` trigger), `cs_tf_moonfang` / `cs_sd_helia` grant 月牙 / 赫莉娅之烬 via a trigger's `grantPet` (old saves get them from `EmberTower.retroGrantPets`).

### Ley-beasts (灵兽, pets)
- Data `src/data/pets.ts` (8 beasts, role, passive, abilities with `unlock` 0 = base / 1 = 觉醒). State `PetSystem` (`session.pets`: level/exp, evolution at 10/20, bond 0–5 capped by the 月井 level, `getBonuses()` merged in `getEquipStats`; pure AI choice `choosePetAction`). Runtime `PetCompanion` (follows, fights the hero's target, abilities, exhaustion at 0 HP, phoenix revive, max-bond rescue). Saved as `SaveData.pets` (`migratePetSave` reads the old `homestead.pets`).
- Pets are met through story beats and side quests, not random drops (table in `docs/homestead-pets.md`). Sheets: `SpriteGenerator.ensurePetSheet(scene, petId, stage)` → `beast_<id>[_e1|_e2]`, se + ne views, idle/walk/attack/cast/hurt (`src/graphics/sprites/pets/`). Panel `src/ui/PetPanel.ts` (P; mercenary panel is U).


### Loot System (D2-style)
Quality tiers: Normal (white) -> Magic (blue, 1-2 affixes) -> Rare (yellow, 3-4) -> Legendary (orange, fixed) -> Set (green). Affixes have tiers 1-5 scaling with zone difficulty.

### Save Data & Upstream Compatibility
- One autosave record (`id: 'autosave'`) in IndexedDB. `CURRENT_SAVE_VERSION` lives in `src/systems/SaveSystem.ts` (currently 3) and `migrateSaveData()` runs the chain (`migrateV1toV2` → `migrateV2toV3`) on load, then persists the upgraded record so it only runs once.
- **Additive only.** A field added to `SaveData` / `homestead` / `player` is optional (`?`) and gets a default on read. That is what keeps a save written by an older build (or by upstream) loading here; a save written here stays loadable upstream as long as the fields upstream already knows keep their shape — do not repurpose an existing field, add a new one.
- **Stable ids.** Saves reference data by id: item `baseId`, `petId`, map ids (`player.currentMap`, `exploration` keys, `towerReturn`), quest ids, achievement progress keys (`kill:<monsterId>`, `level`, `explore`, …). Never rename or delete one of these to change its meaning — add a new id and migrate.
- Normalisers are defensive on read: `migratePetSave()` accepts either `SaveData.pets` or the legacy `homestead.pets` + `activePet`, clamps level/exp/bond and drops unknown pet ids; `HomesteadTower.load()` defaults every tower field (`embers`, `garden`, `expedition`, `blessing`, `towerReturn`) so a pre-tower save comes up empty instead of `undefined`.
- Guards: `SaveMigration.test.ts` (v1 fixture through to v3), `SpiritSaveMigration.test.ts`, `PetSystem.test.ts` (legacy pet block), `cross-area-integration.test.ts` (save → load deep-equal). Extend them whenever you add a saved field.

## Key Conventions

- **Language**: TypeScript strict mode, no `any` unless interfacing with Phaser internals
- **Naming**: PascalCase for classes/types, camelCase for variables/functions, UPPER_SNAKE for constants
- **Imports**: Phaser types imported explicitly, local imports use relative paths
- **UI text**: Chinese (Simplified) for all player-facing strings
- **Tests**: Vitest (`npm test`); tests live in `src/__tests__/`. Run them plus `npx tsc --noEmit` before pushing
- **Phaser patterns**: Use `this.add.*` for game objects, `this.tweens` for animations, `this.time` for timers

## Current State

### Implemented
- 3 playable classes (Warrior, Mage, Rogue) with skill trees; mercenaries, pets, spirit system
- 5 zones with progression (Emerald Plains -> Abyss Rift); maps are hand-authored grids enhanced by `MapGenerator` at load
- Sub-dungeons (`DungeonSystem`), random events, weather, lighting
- Real-time combat with auto-battle toggle, contact-frame hit timing and weighted hit feedback (see Combat Feel)
- Elite monster affixes (`EliteAffixSystem`), difficulty modes (`DifficultySystem`)
- Death penalty: a soul echo (`SoulEcho`) holds 10–20% of carried gold (and some exp on Nightmare/Hell) where the hero fell; walk back to reclaim, die again and it fades. Free below level 5.
- Blacksmith forge (`CraftingSystem`): salvage, reforge, upgrade quality, punch sockets
- Abyss Labyrinth endgame (Zone 6): tier ladder, themed floors, curses, sealed exits, run boons, 卡萨诺尔 boss intro (see Abyss Labyrinth)
- D2-style loot with affixes, identify scrolls, gem sockets, buyback
- Locally generated BGM (Magenta RealTime 2 sidecar) with a corner "generated music" badge; procedural score covers until a take lands (see Generated BGM)
- Equipment (10 slots), inventory, stash panel (stash keeper NPC; homestead warehouse adds slots)
- Quest system with tracking; NPC shops, dialogue trees, quests
- Fog of war, minimap, Ember Tower homestead and ley-beast companions (see above), achievements
- Save/load via IndexedDB; audio (BGM + SFX); zh-CN / en localisation (`t()`)
- Keyboard controls (WASD/arrows, 1-6 skills, TAB auto-combat, Q cycle target, SPACE dodge, R/right-click town portal, I inventory, K skills, M map, H homestead, C character, J quests, P ley-beasts, U mercenary, V achievements, O audio, ESC menu), click or hold-to-move with the mouse (`ZoneScene.updateHoldMove`: the hero keeps walking toward the held pointer, re-pathing as it moves) and mobile touch controls
- Art: all characters, monsters and NPCs are procedural cel-shaded rigs (`src/graphics/sprites/rig/`);
  zone-themed terrain (`src/graphics/terrain/`), props, pooled skill VFX (`src/graphics/vfx/`),
  item/skill icons (`src/graphics/icons/`) and the UI kit (`src/ui/UiKit.ts`) follow
  `docs/art-direction.md`. External PNGs in `public/assets/` still override any texture key.
- Hero sheets are isometric: every action in a front 3/4 (`se`) and back 3/4 (`ne`) view, mirrored
  for sw/nw (`PLAYER_VIEWS`, view-major frames; `ne` anims are `player_<class>_ne_<action>`).
  `rig/HumanView.ts` lifts the side-view keyframes into 3D (lateral axis, ±45° yaw, 2:1 iso drop,
  depth-sorted parts); `CharacterAnimator.resolveFacing` picks view + flip from the screen-space
  move/target vector with hysteresis. Monsters use the same two views (`rig/MonsterView.ts`:
  lofted solids, turned heads, wing planes; radial/amorphous ones like slimes have a single se view
  and mirror it); `Monster` faces its heading or, while attacking, the player. NPCs are drawn in
  the se view only (`NpcKit` over `HumanView`) and mirror toward the player within 3 tiles.

### Needs Work
- **Performance**: first entry to a zone draws its monster/NPC sheets (~1 s on a software
  renderer). Sheets are drawn at `TEXTURE_SCALE` 2 (camera zoom is 1.8, so that is ≥ 1 texel per
  screen pixel) and survive `SpriteGenerator.sheetKeepZones` zone changes (2 on desktop, 1 on
  touch), so walking back to a recent zone is ~0.15 s

## Parallel Agent Guidelines

When multiple agents work simultaneously:

1. **Claim your files**: Each agent should work on distinct files/systems. Avoid editing the same file.
2. **System boundaries**: Systems are loosely coupled via EventBus — safe to develop independently.
3. **Safe to parallelize**:
   - New monster/item/quest data files (additive, no conflicts)
   - New systems (e.g., crafting, achievements) that emit/listen on EventBus
   - UI panels (self-contained in UIScene methods)
   - Art assets (just drop PNGs in the right directory)
4. **Requires coordination**:
   - `ZoneScene.ts` — central game loop, many systems touch it
   - `Player.ts` — adding new stats or abilities affects combat formulas
   - `types.ts` — shared types, changes ripple
5. **Integration pattern**: New systems should export a class, instantiate in `ZoneScene`, and communicate via `EventBus.emit()` / `EventBus.on()`.
