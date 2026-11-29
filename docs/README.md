# Docs

Two kinds of documents live here. Knowing which is which saves you from following a plan that
shipped three months ago.

## Current — describes the game as it is

| File | What it is |
| --- | --- |
| [`game-design.md`](game-design.md) | Systems, formulas, progression, controls, save shape |
| [`story.md`](story.md) | Story bible: myth, timeline, chapters, writing rules |
| [`art-direction.md`](art-direction.md) | Cel-shaded style rules, palettes, engineering rules for art |
| [`homestead-pets.md`](homestead-pets.md) | Ember Tower (余烬之塔) and ley-beast (灵兽) design, with implementation notes at the end |
| [`generated-bgm.md`](generated-bgm.md) | Shipped music beds, the optional local generator, desktop embedding |

`CLAUDE.md` (repository root) is the architecture/conventions guide for contributors, including the
save-data compatibility contract. If a current doc disagrees with the code, the code wins — please
fix the doc in the same change.

## Historical — records of a past milestone

Kept for context; they are **not** maintained and may reference keys, fields or files that no
longer exist.

- [`validation-foundation.md`](validation-foundation.md), [`validation-skills-combat.md`](validation-skills-combat.md),
  [`validation-endgame.md`](validation-endgame.md), [`validation-cross-area.md`](validation-cross-area.md),
  [`val-story-content.md`](val-story-content.md), [`val-visual-polish.md`](val-visual-polish.md),
  [`specs/val-companions.md`](specs/val-companions.md) — milestone acceptance contracts (2026-03)
- `plans/` and `superpowers/` — dated design/implementation plans (`2026-03-*`)

## Adding a doc

- Player-facing behaviour → `game-design.md` or the matching system doc; keep numbers in sync with
  the code (counts of zones, skills, gems, pets, achievements are all enforced by tests).
- Content ids used in prose (`lore_*`, `cs_*`, `q_*`, `pet_*`) must exist in `src/data/`; ids are
  save-stable, so never rename one to fix a doc — fix the doc.
