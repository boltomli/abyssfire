# ACE Music bed pack (Abyssfire)

Tools for the second local music generator:
[ACE Music V1 Flash](https://github.com/boltomli/ACE-Music-V1-Flash) (branch `local/lan-entry`).

| File | What it is |
| --- | --- |
| `aceClient.mjs` | Node client for the local ACE service (`/api/sessions`, `/events`, `/wav`, `/pcm`, `/stop`) |
| `themes.json` | Per-scene tempo, metre and caption — mirrors the game's music registry |
| `prepare_ace_beds.mjs` | Renders the shipped bed pack (`public/assets/audio/bgm_gen_ace/`) |
| `mock_ace_service.mjs` | A stand-in for the ACE service, so the whole path runs without the model |

## Run

```bash
# 1) the ACE service must be running (models loaded)
acemusic service start

# 2) render the pack (needs ffmpeg for the Opus encode)
npm run music:beds:ace

# 3) pick it in the game: audio panel (O) -> Generated music -> ACE Music
#    or open the game with ?bgm=ace
```

Against a LAN entry (HTTPS + password cookie):

```bash
npm run music:beds:ace -- --url https://mac.local:23767 --password <密码> --insecure
```

Without a real service (offline check of the whole chain):

```bash
npm run music:beds:ace:mock      # terminal 1: a fake ACE service on 23765
npm run music:beds:ace -- --url http://127.0.0.1:23765 --only menu --seconds 12
```

## Options

```text
--only <themes>     comma list of themes (default: all seven)
--states <states>   comma list of states (default: explore,combat)
--out <dir>         output folder (default: public/assets/audio/bgm_gen_ace)
--seconds <n>       target length per clip (default: 60)
--seed <n>          base seed (default: from themes.json)
--budget <seconds>  wall-clock budget per generation (default: 170)
--url <url>         ACE service (default: http://127.0.0.1:23765)
--password <pw>     LAN entry password (cookie is derived from it)
--cookie <token>    LAN entry cookie token (instead of the password)
--insecure          accept the LAN entry's self-signed certificate
--bitrate <rate>    Opus bitrate (default: 112k)
--skip-existing     keep clips that are already on disk
--dry-run           print the plan and exit
```

## The two budgets

- A **complete** generation stays under three minutes: the take is stopped at the budget
  (`--budget`, default 170 s) and what was rendered is kept, trimmed to whole bars.
  The manifest records `truncated: true` when that happened.
- A **stream** has no limit: `fetchPcm()` in `aceClient.mjs` pulls raw samples while
  the song is still being written.

See `docs/generated-bgm.md` §11 for the full picture.
