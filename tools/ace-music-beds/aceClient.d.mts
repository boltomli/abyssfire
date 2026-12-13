/**
 * Type declarations for the shared ACE client (tools/ace-music-beds/aceClient.mjs).
 * The implementation is plain Node ESM so the sidecar and the bed builder can
 * both use it without a build step.
 */

export interface AceConfig {
  /** Service base URL, without a trailing slash. */
  base: string;
  /** Cookie header for the LAN entry (empty when not used). */
  cookie: string;
  /** Accept a self-signed certificate (the LAN entry's certificate). */
  insecure: boolean;
}

export interface AceOptions {
  url?: string;
  password?: string;
  cookie?: string;
  insecure?: boolean | string;
}

export interface AceSession {
  id: string;
  status?: string;
  options?: Record<string, unknown>;
  song?: Record<string, unknown>;
  batch?: string[];
}

export interface AceEvent {
  seq: number;
  event: string;
  [key: string]: unknown;
}

export interface AceEventPage {
  events: AceEvent[];
  status?: string;
}

export interface AceMetadata {
  bpm?: number;
  keyscale?: string;
  timesignature?: number;
  duration?: number;
  caption?: string;
}

export interface AceRenderProgress {
  seconds: number;
  status: string;
  metadata: AceMetadata | null;
}

export interface AceRenderOptions {
  caption: string;
  durationS: number;
  seed?: number;
  budgetMs?: number;
  pollMs?: number;
  bpm?: number;
  timesignature?: number;
  keyscale?: string;
  onProgress?: (progress: AceRenderProgress) => void;
}

export interface AceRenderResult {
  id: string;
  /** The rendered song as a RIFF/WAVE buffer (48 kHz stereo). */
  wav: Buffer;
  /** Seconds of audio the service reported as rendered. */
  seconds: number;
  /** True when the budget ran out and the take was stopped early. */
  truncated: boolean;
  elapsedMs: number;
  metadata: AceMetadata | null;
  seed?: number;
  status: string;
  caption: string;
}

export interface AceWavHeader {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  frames: number;
}

export const DEFAULT_ACE_URL: string;
export const ACE_SAMPLE_RATE: number;
export const DEFAULT_BUDGET_MS: number;
export const DEFAULT_POLL_MS: number;
export const MAX_TAKE_SECONDS: number;

export function lanCookieToken(password: string): string;
export function resolveAceConfig(options?: AceOptions): AceConfig;
export function request(
  config: AceConfig,
  method: string,
  path: string,
  options?: { body?: Buffer | string; headers?: Record<string, string>; timeoutMs?: number },
): Promise<{ status: number; headers: Record<string, string>; body: Buffer }>;
export function ping(config: AceConfig, timeoutMs?: number): Promise<boolean>;
export function createSession(
  config: AceConfig,
  options: {
    caption: string;
    durationS: number;
    seed?: number;
    bpm?: number;
    timesignature?: number;
    keyscale?: string;
    timeoutMs?: number;
  },
): Promise<AceSession>;
export function getSession(config: AceConfig, id: string, timeoutMs?: number): Promise<AceSession>;
export function getEvents(config: AceConfig, id: string, since?: number, timeoutMs?: number): Promise<AceEventPage>;
export function stopSession(config: AceConfig, id: string, timeoutMs?: number): Promise<unknown>;
export function fetchWav(config: AceConfig, id: string, timeoutMs?: number): Promise<Buffer>;
export function fetchPcm(config: AceConfig, id: string, start: number, end: number, timeoutMs?: number): Promise<Buffer>;
export function readWavHeader(buffer: Buffer): AceWavHeader;
export function renderTake(config: AceConfig, options: AceRenderOptions): Promise<AceRenderResult>;
