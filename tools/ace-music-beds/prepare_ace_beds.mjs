#!/usr/bin/env node
/**
 * prepare_ace_beds.mjs — build the ACE Music bed pack for the game.
 *
 * For every scene theme (menu + the five zones + the homestead) and both
 * playable music states this renders one long, beat-aligned take with
 * [ACE Music V1 Flash](https://github.com/boltomli/ACE-Music-V1-Flash) and
 * writes:
 *
 *     public/assets/audio/bgm_gen_ace/<theme>_<state>.ogg   Opus (Ogg), ~60 s
 *     public/assets/audio/bgm_gen_ace/manifest.json         beat map + caption
 *
 * The pack mirrors the shipped Magenta RealTime pack (tools/mrt-desktop-embed/
 * prepare_beds.py): the clip length is snapped to whole bars at the theme's
 * tempo so the loop lands on a downbeat, and the manifest records bpm,
 * beatsPerBar, bars and the exact loopStart/loopEnd sample positions. The game
 * loads these into the bgm_gen_ace_{theme}_{state} AudioLoader keys.
 *
 * Budget: one *complete* generation must stay under three minutes, so each take
 * gets a wall-clock budget (170 s by default). When the budget runs out the
 * song is stopped and the partial render is kept, trimmed to whole bars — the
 * pack is always usable, and the manifest records that the take was truncated.
 * (Streaming has no such limit; see fetchPcm in aceClient.mjs.)
 *
 * Usage:
 *   node tools/ace-music-beds/prepare_ace_beds.mjs [options]
 *
 *   --only <themes>     comma list of themes (default: all)
 *   --states <states>   comma list of states (default: explore,combat)
 *   --out <dir>         output folder (default: public/assets/audio/bgm_gen_ace)
 *   --seconds <n>       target length per clip (default: 60)
 *   --seed <n>          base seed (default: from themes.json)
 *   --budget <seconds>  wall-clock budget per generation (default: 170)
 *   --url <url>         ACE service (default: http://127.0.0.1:23765)
 *   --password <pw>     LAN entry password (branch local/lan-entry)
 *   --cookie <token>    LAN entry cookie token (instead of the password)
 *   --insecure          accept the LAN entry's self-signed certificate
 *   --bitrate <rate>    Opus bitrate (default: 112k)
 *   --skip-existing     keep clips that are already on disk
 *   --dry-run           print the plan and exit
 */

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACE_SAMPLE_RATE,
  DEFAULT_BUDGET_MS,
  readWavHeader,
  renderTake,
  resolveAceConfig,
} from './aceClient.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, '..', '..');
const THEMES_FILE = join(HERE, 'themes.json');
const DEFAULT_OUT = join(REPO, 'public', 'assets', 'audio', 'bgm_gen_ace');
const ENGINE = 'ace-music-v1-flash';

/** Parses --key value / --flag arguments. */
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      args._.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
  return args;
}

/** Runs a command and resolves with its stdout (throws on a non-zero exit). */
function run(command, commandArgs) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(command, commandArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { err += chunk; });
    child.on('error', rejectPromise);
    child.on('close', (code) => {
      if (code === 0) resolvePromise(out);
      else rejectPromise(new Error(command + ' exited with ' + code + ': ' + (err.trim() || out.trim())));
    });
  });
}

/** Trims to an exact sample count and encodes to Opus. */
async function encodeOgg(wavPath, oggPath, loopFrames, bitrate) {
  await mkdir(dirname(oggPath), { recursive: true });
  await run('ffmpeg', [
    '-y', '-loglevel', 'error',
    '-i', wavPath,
    '-af', 'atrim=end_sample=' + loopFrames,
    '-ar', String(ACE_SAMPLE_RATE),
    '-ac', '2',
    '-c:a', 'libopus',
    '-b:a', bitrate,
    '-vbr', 'on',
    '-application', 'audio',
    oggPath,
  ]);
}

/** Sample count the browser will decode from the encoded file. */
async function decodedSamples(oggPath) {
  const out = await run('ffprobe', [
    '-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=duration',
    '-of', 'json', oggPath,
  ]);
  const info = JSON.parse(out).streams?.[0] ?? {};
  return Math.round(Number(info.duration ?? 0) * ACE_SAMPLE_RATE);
}

function barSeconds(bpm, beatsPerBar) {
  return (beatsPerBar * 60) / bpm;
}

/** Whole bars closest to the target length (so the loop lands on a downbeat). */
function planBars(bpm, beatsPerBar, target) {
  const bars = Math.max(1, Math.round(target / barSeconds(bpm, beatsPerBar)));
  return { bars, seconds: bars * barSeconds(bpm, beatsPerBar) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const table = JSON.parse(await readFile(THEMES_FILE, 'utf8'));

  const themeIds = args.only
    ? String(args.only).split(',').map((s) => s.trim()).filter(Boolean)
    : Object.keys(table.themes);
  const stateIds = args.states
    ? String(args.states).split(',').map((s) => s.trim()).filter(Boolean)
    : Object.keys(table.states);

  const unknownThemes = themeIds.filter((id) => !table.themes[id]);
  if (unknownThemes.length) throw new Error('unknown theme(s): ' + unknownThemes.join(', '));
  const unknownStates = stateIds.filter((id) => !table.states[id]);
  if (unknownStates.length) throw new Error('unknown state(s): ' + unknownStates.join(', '));

  const outDir = resolve(String(args.out ?? DEFAULT_OUT));
  const targetSeconds = Number(args.seconds ?? table.targetSeconds ?? 60);
  const baseSeed = Number(args.seed ?? table.seed ?? 20260214);
  const budgetMs = Math.round(Number(args.budget ?? DEFAULT_BUDGET_MS / 1000)) * 1000;
  const bitrate = String(args.bitrate ?? '112k');

  const config = resolveAceConfig({
    url: args.url,
    password: args.password,
    cookie: args.cookie,
    insecure: args.insecure,
  });

  console.log('[ace-beds] service ' + config.base + (config.cookie ? ' (LAN entry cookie)' : ''));
  console.log('[ace-beds] out ' + outDir);
  console.log('[ace-beds] ' + themeIds.length + ' theme(s) x ' + stateIds.length + ' state(s), '
    + targetSeconds + 's each, budget ' + budgetMs / 1000 + 's');

  if (args['dry-run']) {
    for (const theme of themeIds) {
      const themeTable = table.themes[theme];
      const plan = planBars(themeTable.bpm, themeTable.beatsPerBar, targetSeconds);
      console.log('  ' + theme + ': ' + plan.bars + ' bars @ ' + themeTable.bpm + ' bpm = '
        + plan.seconds.toFixed(3) + 's');
    }
    return 0;
  }

  await mkdir(outDir, { recursive: true });

  const manifestPath = join(outDir, 'manifest.json');
  let manifest = { version: 1, sampleRate: ACE_SAMPLE_RATE, dir: 'bgm_gen_ace', engine: ENGINE, clips: {} };
  if (existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(await readFile(manifestPath, 'utf8'));
      manifest = { ...manifest, ...existing, clips: existing.clips ?? {} };
    } catch {
      // A broken manifest is rebuilt from scratch.
    }
  }

  const total = themeIds.length * stateIds.length;
  let done = 0;

  for (const theme of themeIds) {
    const themeTable = table.themes[theme];
    for (const state of stateIds) {
      done += 1;
      const clipId = theme + '_' + state;
      const oggPath = join(outDir, clipId + '.ogg');
      if (args['skip-existing'] && existsSync(oggPath) && manifest.clips[clipId]) {
        console.log('[' + done + '/' + total + '] skip ' + clipId);
        continue;
      }

      const plan = planBars(themeTable.bpm, themeTable.beatsPerBar, targetSeconds);
      const caption = String(table.states[state].caption)
        .replace('{label}', themeTable.label)
        .replace('{bpm}', String(themeTable.bpm));
      // A stable per-clip seed: same caption + same seed gives the same take.
      const seed = (baseSeed + done * 7919) % 2147483647;

      const started = Date.now();
      const take = await renderTake(config, {
        caption,
        durationS: plan.seconds,
        seed,
        budgetMs,
        bpm: themeTable.bpm,
        timesignature: themeTable.beatsPerBar,
        onProgress: (progress) => {
          process.stdout.write('\r[' + done + '/' + total + '] ' + clipId + ': '
            + progress.seconds.toFixed(1) + 's audio');
        },
      });
      process.stdout.write('\r');

      const header = readWavHeader(take.wav);
      const actualBpm = Number(take.metadata?.bpm) || themeTable.bpm;
      const actualBeats = Number(take.metadata?.timesignature) || themeTable.beatsPerBar;
      const barFrames = Math.max(1, Math.round(barSeconds(actualBpm, actualBeats) * header.sampleRate));
      const usableBars = Math.floor(header.frames / barFrames);
      if (usableBars < 1) {
        throw new Error(clipId + ': rendered ' + header.frames + ' frames, less than one bar (' + barFrames + ')');
      }
      const loopFrames = usableBars * barFrames;

      const wavPath = join(outDir, '.' + clipId + '.wav');
      await writeFile(wavPath, take.wav);
      try {
        await encodeOgg(wavPath, oggPath, loopFrames, bitrate);
      } finally {
        await rm(wavPath, { force: true });
      }
      const decoded = await decodedSamples(oggPath);
      const size = statSync(oggPath).size;

      manifest.clips[clipId] = {
        theme,
        state,
        file: clipId + '.ogg',
        bpm: actualBpm,
        beatsPerBar: actualBeats,
        bars: usableBars,
        beats: usableBars * actualBeats,
        sampleRate: header.sampleRate,
        loopStart: 0,
        loopEnd: loopFrames,
        durationSec: Number((loopFrames / header.sampleRate).toFixed(3)),
        decodedSamples: decoded,
        prompt: caption,
        backend: ENGINE,
        engine: ENGINE,
        seed,
        requestedSeconds: Number(plan.seconds.toFixed(3)),
        generatedSec: Number((loopFrames / header.sampleRate).toFixed(3)),
        truncated: Boolean(take.truncated),
      };
      await writeFile(manifestPath, JSON.stringify(manifest, null, 1), 'utf8');
      console.log('[' + done + '/' + total + '] ' + clipId + ': ' + usableBars + ' bars @ ' + actualBpm
        + ' bpm = ' + (loopFrames / header.sampleRate).toFixed(3) + 's, ' + (size / 1024).toFixed(0)
        + ' KB, render ' + ((Date.now() - started) / 1000).toFixed(1) + 's'
        + (take.truncated ? ' (truncated at the budget)' : ''));
    }
  }

  await writeFile(manifestPath, JSON.stringify(manifest, null, 1), 'utf8');
  await writeFile(
    join(outDir, 'CREDITS.md'),
    [
      '# Credits - ACE Music bed pack',
      '',
      'Every clip in this folder was generated on this machine with',
      '[ACE Music V1 Flash](https://github.com/boltomli/ACE-Music-V1-Flash) (branch local/lan-entry).',
      '',
      '- Code: Apache License 2.0.',
      '- Model weights: ACE Music v1 Flash Community License Agreement.',
      '- Captions and the tempo per scene come from tools/ace-music-beds/themes.json,',
      "  which mirrors the game's music registry.",
      '',
      'Regenerate with: npm run music:beds:ace',
      '',
    ].join('\n'),
    'utf8',
  );

  const packBytes = Object.values(manifest.clips)
    .map((clip) => join(outDir, clip.file))
    .filter((file) => existsSync(file))
    .reduce((sum, file) => sum + statSync(file).size, 0);
  console.log('[ace-beds] ' + Object.keys(manifest.clips).length + ' clip(s), '
    + (packBytes / 1e6).toFixed(1) + ' MB -> ' + manifestPath);
  return 0;
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error('[ace-beds] failed: ' + (error?.message ?? error));
  process.exitCode = 1;
}
