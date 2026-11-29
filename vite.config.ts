import { defineConfig } from 'vite';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/** Shipped generated beds (tools/mrt-desktop-embed/prepare_beds.py output). */
function getBgmGenBeds(): unknown {
  const file = resolve(process.cwd(), 'public/assets/audio/bgm_gen/manifest.json');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // No pack built yet: the game falls back to the CC0 content pack / procedural score.
    return { version: 1, sampleRate: 48000, clips: {} };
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
    __BGM_GEN_BEDS__: JSON.stringify(getBgmGenBeds()),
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
