/**
 * Upstream data-compatibility guard.
 *
 * Saves, achievements and cross-references point at content by id, so every id
 * that shipped in the released build (git `origin/main`) has to keep resolving
 * here: an old save holds item `baseId`s, `petId`s, map ids, quest ids and
 * `kill:<monsterId>` achievement keys, and released content is also what players'
 * bookmarks and the wiki describe.
 *
 * The snapshot below was taken from origin/main. Append new upstream ids when
 * content lands there; never remove an entry — a removal means old saves break.
 */
import { describe, it, expect } from 'vitest';
import { AllItemBases } from '../data/items/bases';
import { getMonsterDef } from '../data/monsters';
import { AllQuests } from '../data/quests/all_quests';
import { NPCDefinitions } from '../data/npcs';
import { AllMaps, MapOrder } from '../data/maps';
import { PETS, getPetDef } from '../data/pets';
import { ACHIEVEMENTS } from '../systems/AchievementSystem';
import { CURRENT_SAVE_VERSION, migrateSaveData } from '../systems/SaveSystem';
import { migratePetSave } from '../systems/PetSystem';
import type { SaveData } from '../data/types';

const UPSTREAM_MAP_IDS = String.raw`
emerald_plains twilight_forest anvil_mountains scorching_desert abyss_rift ember_tower
`.trim().split(/\s+/);

const UPSTREAM_PET_IDS = String.raw`
pet_sprite pet_owl pet_storm_wolf pet_cat pet_jade_tortoise pet_dragon pet_phoenix
pet_void_butterfly
`.trim().split(/\s+/);

const UPSTREAM_ITEM_BASE_IDS = String.raw`
w_rusty_sword w_short_sword w_broad_sword w_battle_axe w_dagger w_stiletto w_short_bow w_long_bow
w_oak_staff w_arcane_staff w_wooden_shield w_iron_shield w_militia_sword w_kris w_composite_bow
w_rune_staff w_tower_shield w_claymore w_assassin_blade w_war_bow w_elder_staff w_kite_shield
w_flamberge w_shadow_blade w_eagle_bow w_lich_staff w_runic_shield w_demon_blade w_abyssal_staff
w_abyssal_bow w_abyssal_dagger w_abyssal_shield a_cloth_cap a_leather_helm a_iron_helm
a_quilted_armor a_leather_armor a_chain_mail a_plate_armor a_leather_gloves a_chain_gloves
a_leather_boots a_chain_boots a_leather_belt a_heavy_belt a_full_helm a_scale_mail a_gauntlets
a_greaves a_war_belt a_heavy_plate_armor a_plate_helm a_plate_gloves a_plate_boots a_plated_belt
a_demon_helm a_demon_armor a_demon_gloves a_demon_boots a_dragon_armor a_dragon_helm j_copper_ring
j_silver_ring j_gold_ring j_platinum_ring j_bone_amulet j_jade_amulet j_arcane_amulet
c_hp_potion_s c_hp_potion_m c_hp_potion_l c_mp_potion_s c_mp_potion_m c_antidote c_tp_scroll
c_ley_fruit c_id_scroll g_ruby_1 g_ruby_2 g_ruby_3 g_sapphire_1 g_sapphire_2 g_sapphire_3
g_emerald_1 g_emerald_2 g_emerald_3 g_topaz_1 g_topaz_2 g_topaz_3 g_diamond_1 g_diamond_2
g_diamond_3 g_diamond_4 g_diamond_5 m_scrap m_dust m_essence
`.trim().split(/\s+/);

const UPSTREAM_MONSTER_IDS = String.raw`
slime_green goblin goblin_chief skeleton zombie werewolf werewolf_alpha gargoyle stone_golem
mountain_troll fire_elemental desert_scorpion sandworm phoenix imp lesser_demon succubus
demon_lord
`.trim().split(/\s+/);

const UPSTREAM_QUEST_IDS = String.raw`
q_kill_slimes q_kill_goblins q_explore_goblin_camp q_find_goblin_chief q_secure_plains
q_collect_slime_gel q_herb_gathering q_lost_pendant q_bandit_trouble q_explore_forest
q_kill_undead q_talk_hermit q_kill_werewolf_alpha q_seal_dark_source q_collect_wolf_pelts
q_lost_scout q_spider_nest q_ancient_relic q_explore_dwarf_ruins q_kill_gargoyles
q_collect_dwarf_relics q_reforge_artifact q_kill_stone_guardian q_crystal_mining q_trapped_miners
q_mountain_bandits q_dragon_egg q_explore_desert q_kill_fire_elementals q_explore_oasis
q_kill_sandworms q_seal_fire_rift q_water_supply q_scorpion_venom q_buried_treasure
q_mirage_beasts q_explore_abyss q_kill_demons q_collect_demon_essence q_forge_seal
q_kill_abyss_lord q_corrupted_souls q_fallen_hero q_void_crystals q_demon_weaponry
q_pet_jade_tortoise q_pet_sprite_friend q_pet_owl q_pet_cat q_pet_dragon q_escort_merchant_plains
q_escort_survivor_desert q_defend_camp_forest q_defend_seal_abyss q_investigate_ruins_mountains
q_investigate_corruption_forest q_craft_dwarf_weapon q_craft_fire_ward
`.trim().split(/\s+/);

const UPSTREAM_NPC_IDS = String.raw`
blacksmith merchant stash quest_elder quest_scout forest_hermit blacksmith_advanced quest_dwarf
quest_nomad quest_warden merchant_desert plains_herbalist plains_wanderer forest_tracker
forest_spirit_medium mountain_miner mountain_rune_scholar desert_archaeologist
desert_water_diviner abyss_fallen_knight abyss_void_researcher tower_elder tower_herbalist
tower_hermit tower_dwarf tower_nomad tower_warden
`.trim().split(/\s+/);

const UPSTREAM_ACHIEVEMENT_IDS = String.raw`
ach_first_kill ach_kill_100 ach_kill_500 ach_kill_slime ach_kill_goblin_chief ach_kill_demon_lord
ach_level_10 ach_level_25 ach_level_50 ach_explore_all ach_quest_10 ach_collect_legendary
`.trim().split(/\s+/);

describe('upstream data ids still resolve', () => {
  it('keeps every shipped map id', () => {
    for (const id of UPSTREAM_MAP_IDS) expect(AllMaps[id], id).toBeDefined();
    expect(MapOrder).toContain('emerald_plains');
  });

  it('keeps every shipped item base id', () => {
    const known = new Set(AllItemBases.map(b => b.id));
    for (const id of UPSTREAM_ITEM_BASE_IDS) expect(known.has(id), id).toBe(true);
  });

  it('keeps every shipped monster id', () => {
    for (const id of UPSTREAM_MONSTER_IDS) expect(getMonsterDef(id), id).toBeDefined();
  });

  it('keeps every shipped quest id', () => {
    const known = new Set(AllQuests.map(q => q.id));
    for (const id of UPSTREAM_QUEST_IDS) expect(known.has(id), id).toBe(true);
  });

  it('keeps every shipped NPC id', () => {
    for (const id of UPSTREAM_NPC_IDS) expect(NPCDefinitions[id], id).toBeDefined();
  });

  it('keeps every shipped ley-beast id', () => {
    for (const id of UPSTREAM_PET_IDS) expect(getPetDef(id), id).toBeDefined();
    expect(PETS.map(p => p.id).sort()).toEqual([...UPSTREAM_PET_IDS].sort());
  });

  it('keeps every shipped achievement id and its kill target', () => {
    const known = new Set(ACHIEVEMENTS.map(a => a.id));
    for (const id of UPSTREAM_ACHIEVEMENT_IDS) expect(known.has(id), id).toBe(true);
    for (const ach of ACHIEVEMENTS) {
      if (!ach.targetId || ach.type !== 'kill') continue;
      expect(getMonsterDef(ach.targetId), ach.id).toBeDefined();
    }
  });
});

describe('save format stays loadable across versions', () => {
  /** A released-build save: version 1, no spirit, no tower block, no abyss record. */
  function releasedSave(): SaveData {
    return {
      id: 'autosave',
      version: 1,
      timestamp: 0,
      classId: 'warrior',
      player: {
        level: 12,
        exp: 340,
        gold: 900,
        hp: 120,
        maxHp: 180,
        mana: 20,
        maxMana: 60,
        stats: { str: 20, dex: 10, vit: 15, int: 5, spi: 5, lck: 5 },
        freeStatPoints: 5,
        freeSkillPoints: 1,
        skillLevels: { slash: 3 },
        tileCol: 40,
        tileRow: 40,
        currentMap: 'emerald_plains',
      },
      inventory: [
        {
          uid: 'u1',
          baseId: 'w_sword_01',
          name: '剑',
          quality: 'normal',
          level: 3,
          affixes: [],
          identified: true,
          stats: {},
        } as never,
      ],
      equipment: {},
      stash: [],
      quests: [],
      exploration: { emerald_plains: [[true]] },
      homestead: {
        buildings: { herb_garden: 2 },
        pets: [{ petId: 'pet_storm_wolf', level: 4, exp: 10 }],
        activePet: 'pet_storm_wolf',
      },
      achievements: { kill: 3 },
      settings: { autoCombat: false, musicVolume: 0.5, sfxVolume: 0.7, autoLootMode: 'off' },
      difficulty: 'normal',
      completedDifficulties: [],
    } as SaveData;
  }

  it('migrates a released save to the current version without losing data', () => {
    const migrated = migrateSaveData(releasedSave());
    expect(migrated.version).toBe(CURRENT_SAVE_VERSION);
    expect(migrated.player.skillLevels).toEqual({ slash: 3 });
    expect(migrated.homestead.buildings.herb_garden).toBe(2);
    expect(migrated.homestead.pets).toHaveLength(1);
    expect(migrated.player.spirit).toBeDefined();
  });

  it('is idempotent', () => {
    const once = migrateSaveData(releasedSave());
    const twice = migrateSaveData(once);
    expect(twice).toEqual(once);
  });

  it('reads the legacy pet block into the ley-beast shape', () => {
    const pets = migratePetSave(releasedSave());
    expect(pets.active).toBe('pet_storm_wolf');
    expect(pets.owned[0]).toMatchObject({ petId: 'pet_storm_wolf', level: 4, bond: 0 });
  });

  it('leaves post-release blocks absent on a pre-tower save', () => {
    const save = releasedSave();
    const homestead = save.homestead as unknown as Record<string, unknown>;
    expect(homestead.embers).toBeUndefined();
    expect(homestead.garden).toBeUndefined();
    expect(save.pets).toBeUndefined();
    expect(migrateSaveData(save).version).toBe(CURRENT_SAVE_VERSION);
  });
});
