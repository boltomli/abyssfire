import { defineConfig } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Shipped generated beds.
 *
 * `bgm_gen` is the Magenta RealTime pack (tools/mrt-desktop-embed/prepare_beds.py),
 * `bgm_gen_ace` the ACE Music pack (tools/ace-music-beds/prepare_ace_beds.mjs).
 * A pack that was never built simply has no clips.
 */
function getBgmGenBeds(dir: 'bgm_gen' | 'bgm_gen_ace'): unknown {
  const file = resolve(process.cwd(), `public/assets/audio/${dir}/manifest.json`);
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // No pack built yet: the game falls back to the CC0 content pack / procedural score.
    return { version: 1, sampleRate: 48000, dir, clips: {} };
  }
}

function getBgmManifest(): Record<string, string> {
  const directory = resolve(process.cwd(), 'public/assets/audio/bgm');
  return Object.fromEntries(
    readdirSync(directory)
      .filter(file => file.endsWith('.mp3'))
      .map(file => [file.replace(/\.mp3$/, ''), `assets/audio/bgm/${file}`]),
  );
}

export default defineConfig({
  base: process.env.NODE_ENV === 'production' ? './' : '/abyssfire/',
  define: {
    __BGM_MANIFEST__: JSON.stringify(getBgmManifest()),
    __BGM_GEN_BEDS__: JSON.stringify(getBgmGenBeds('bgm_gen')),
    __BGM_GEN_BEDS_ACE__: JSON.stringify(getBgmGenBeds('bgm_gen_ace')),
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/phaser/')) return 'vendor-phaser';
          if (id.includes('/node_modules/dexie/')) return 'vendor-dexie';
        },
      },
    },
  },
});
