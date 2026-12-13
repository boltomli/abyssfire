/// <reference types="vite/client" />

declare const __BGM_MANIFEST__: Readonly<Record<string, string>>;

/** Shipped generated BGM beds (public/assets/audio/bgm_gen/manifest.json). */
declare var __BGM_GEN_BEDS__: import('./systems/audio/bgmBeds').BedManifest | undefined;

/** Shipped ACE Music BGM beds (public/assets/audio/bgm_gen_ace/manifest.json). */
declare var __BGM_GEN_BEDS_ACE__: import('./systems/audio/bgmBeds').BedManifest | undefined;
