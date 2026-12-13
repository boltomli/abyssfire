/**
 * GenerativeMusicBridge — client for the optional local music server
 * (tools/mrt-music-server), i.e. form D of docs/design.md: *pre-generated pack
 * plays instantly, a background take for the new state fades in when it lands*.
 *
 * Responsibilities, in the spirit of docs/design.md §3/§6:
 *   - Report state (zone theme + music state) and never block the game on it.
 *   - Ask the sidecar for one take per state, cache-hit first, queue-limit one:
 *     a new request supersedes a superseded state instead of piling up.
 *   - Decode the finished take into AudioLoader under `bgm_gen_{theme}_{state}`
 *     so MusicEngine can crossfade it in on its own transition.
 *   - Degrade silently: no server, server death, decode failure or timeout all
 *     leave the procedural score / content pack playing.
 *
 * The bridge owns no timers outside `dispose()` and no UI: AudioManager emits the
 * EventBus event the HUD listens to.
 */

import type { AudioLoader } from './AudioLoader';
import { composeMusicPrompt, type MusicPrompt, type MusicThreat } from './MusicPromptComposer';
import { generatedBgmKey, type GenerationState } from './generatedMusic';
import type { MusicState } from './types';

export interface GeneratedMusicStatus {
  /** Music server base URL, or null when generation is disabled. */
  server: string | null;
  /** Generation lifecycle for the desired state. */
  state: GenerationState;
  /** Zone theme the take belongs to. */
  theme: string | null;
  /** Prompt of the take (playing or requested). */
  prompt: string | null;
  /** Backend that produced the take, as reported by the server. */
  backend: string | null;
  /** Short technical note ('unreachable', 'timeout', …) for logs / tooltips. */
  note: string | null;
  /** AudioLoader key of the installed take, when one is playing. */
  key: string | null;
}

export interface GenerativeMusicOptions {
  loader: AudioLoader;
  /** Decode target; returns null until the AudioContext is unlocked. */
  getContext: () => AudioContext | null;
  /** Resolved base URL; null disables generation (`?mrt=off`). */
  serverUrl: string | null;
  /** Called after a take is decoded into the loader, when it matches the wanted state. */
  onTakeReady?: (theme: string, state: MusicState) => void;
  /** Called whenever the status snapshot changes. */
  onStatusChange?: (status: GeneratedMusicStatus) => void;
  fetchImpl?: typeof fetch;
  /** Poll interval for a queued job. */
  pollMs?: number;
  /** Give up on a queued job after this long (CPU generation is minutes, not seconds). */
  jobTimeoutMs?: number;
  /** Health-check timeout. */
  probeTimeoutMs?: number;
  /** How long to wait before probing an unreachable server again. */
  retryMs?: number;
  /** Stage/threat colouring for the prompt (docs/design.md §4.2). */
  threat?: MusicThreat | (() => MusicThreat);
  progress?: () => number;
  /**
   * Where the take is stored. Defaults to the default generated namespace;
   * the AudioManager points it at the bed pack the player selected, so a live
   * take replaces that pack's bed instead of sitting next to it.
   */
  keyFor?: (theme: string, state: MusicState) => string;
}

interface Job {
  id: string;
  signature: string;
  theme: string;
  state: MusicState;
  prompt: string;
  startedAt: number;
  timer: ReturnType<typeof setTimeout> | null;
  progressS: number;
}

interface ServeResponse {
  status?: string;
  url?: string;
  jobId?: string;
  backend?: string;
  model?: string;
  error?: string;
  /** Seconds of audio already rendered for a running job. */
  progressS?: number;
}

const DEFAULT_POLL_MS = 1500;
const DEFAULT_JOB_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_PROBE_TIMEOUT_MS = 1500;
const DEFAULT_RETRY_MS = 20_000;

/** Narrow an unknown JSON body to a record without `any`. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined;
}

export class GenerativeMusicBridge {
  private readonly loader: AudioLoader;
  private readonly getContext: () => AudioContext | null;
  private readonly serverUrl: string | null;
  private readonly onTakeReady?: (theme: string, state: MusicState) => void;
  private readonly onStatusChange?: (status: GeneratedMusicStatus) => void;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly pollMs: number;
  private readonly jobTimeoutMs: number;
  private readonly probeTimeoutMs: number;
  private readonly retryMs: number;
  private readonly threat: () => MusicThreat;
  private readonly progress: () => number;
  private readonly keyFor: (theme: string, state: MusicState) => string;
  /**
   * Keys of the takes this bridge installed. A *shipped bed* lives under the
   * same kind of key, so it must not be mistaken for a take we already have —
   * otherwise the bridge would never ask the server for anything.
   */
  private readonly takes = new Set<string>();

  private status: GeneratedMusicStatus;
  private desired: { theme: string; state: MusicState } | null = null;
  private job: Job | null = null;
  /** Signature of the probe/request chain currently in flight (dedupes bursts). */
  private pendingSignature: string | null = null;
  private inflight = new Set<AbortController>();
  private online = false;
  private lastProbeAt = 0;
  private disposed = false;
  private tasks = new Set<Promise<void>>();
  private lastEmitted = '';

  constructor(options: GenerativeMusicOptions) {
    this.loader = options.loader;
    this.getContext = options.getContext;
    this.serverUrl = options.serverUrl;
    this.onTakeReady = options.onTakeReady;
    this.onStatusChange = options.onStatusChange;
    this.fetchImpl = options.fetchImpl;
    this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
    this.jobTimeoutMs = options.jobTimeoutMs ?? DEFAULT_JOB_TIMEOUT_MS;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
    this.retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
    const threatOption: MusicThreat | (() => MusicThreat) | undefined = options.threat;
    this.threat = threatOption === undefined
      ? (): MusicThreat => 'low'
      : typeof threatOption === 'function'
        ? threatOption
        : (): MusicThreat => threatOption;
    this.progress = options.progress ?? (() => 0);
    this.keyFor = options.keyFor ?? ((theme, state) => generatedBgmKey(theme, state));
    this.status = {
      server: options.serverUrl,
      state: 'off',
      theme: null,
      prompt: null,
      backend: null,
      note: options.serverUrl ? null : 'disabled',
      key: null,
    };
  }

  /** Current snapshot (stable object, copied on read). */
  getStatus(): GeneratedMusicStatus {
    return { ...this.status };
  }

  get enabled(): boolean {
    return this.serverUrl !== null && !this.disposed;
  }

  /**
   * Tell the bridge what the game should be listening to. Cheap when nothing
   * changed; never awaits the network.
   */
  request(themeId: string | null, state: MusicState): void {
    if (!this.enabled || !themeId) return;
    this.desired = { theme: themeId, state };

    // Victory uses a baked stinger — never generated.
    const prompt = composeMusicPrompt({
      theme: themeId,
      state,
      progress: this.progress(),
      threat: this.threat(),
    });
    if (!prompt) {
      this.clearJob();
      this.patch({ state: 'off', theme: themeId, prompt: null, note: null });
      return;
    }

    const key = this.keyFor(themeId, state);
    if (this.takes.has(key) && this.loader.has(key)) {
      this.clearJob();
      this.patch({ state: 'ready', theme: themeId, prompt: prompt.prompt, key, note: null });
      return;
    }

    if (this.job && this.job.signature === prompt.signature) return;
    if (this.pendingSignature === prompt.signature) return;
    if (!this.online && Date.now() - this.lastProbeAt < this.retryMs) return;

    this.clearJob();
    this.patch({ state: 'probing', theme: themeId, prompt: prompt.prompt, key: null, note: null });
    this.track(this.startRun(prompt));
  }

  /**
   * Awaits the in-flight probe/request/install chain and any queued poll timers
   * (tests, graceful shutdown). A job that is still rendering keeps waiting in the
   * background — bounded here so this can never hang the caller.
   */
  async whenSettled(ticks = 64): Promise<void> {
    for (let i = 0; i < ticks; i++) {
      if (this.tasks.size === 0 && !this.job?.timer) return;
      await Promise.all([...this.tasks]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clearJob();
    for (const controller of this.inflight) controller.abort();
    this.inflight.clear();
    this.online = false;
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private track(task: Promise<void>): void {
    this.tasks.add(task);
    void task.catch(() => undefined).finally(() => { this.tasks.delete(task); });
  }

  /** One probe → request cycle; a burst of identical requests is deduped by signature. */
  private startRun(prompt: MusicPrompt): Promise<void> {
    this.pendingSignature = prompt.signature;
    const run = this.run(prompt).finally(() => {
      if (this.pendingSignature === prompt.signature) this.pendingSignature = null;
    });
    return run;
  }

  private async run(prompt: MusicPrompt): Promise<void> {
    this.lastProbeAt = Date.now();
    const health = await this.fetchJson('/health', undefined, this.probeTimeoutMs);
    if (!health) {
      this.online = false;
      this.patch({ state: 'error', note: 'unreachable' });
      return;
    }
    this.online = true;

    const body = JSON.stringify({
      key: prompt.signature,
      prompt: prompt.prompt,
      durationS: prompt.durationS,
      theme: prompt.theme,
      state: prompt.state,
    });
    const response = await this.fetchJson('/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    }, this.probeTimeoutMs * 2);
    if (!response) {
      this.patch({ state: 'error', note: 'generate-failed' });
      return;
    }

    const url = asString(response.url);
    if (response.status === 'ready' && url) {
      await this.install(url, prompt, asString(response.backend) ?? null);
      return;
    }

    const jobId = asString(response.jobId);
    if (response.status === 'queued' && jobId) {
      this.job = {
        id: jobId,
        signature: prompt.signature,
        theme: prompt.theme,
        state: prompt.state,
        prompt: prompt.prompt,
        startedAt: Date.now(),
        timer: null,
        progressS: 0,
      };
      this.patch({ state: 'queued', backend: asString(response.backend) ?? this.status.backend, note: null });
      this.schedulePoll();
      return;
    }

    this.patch({ state: 'error', note: asString(response.error) ?? 'bad-response' });
  }

  private schedulePoll(): void {
    const job = this.job;
    if (!job || this.disposed) return;
    job.timer = setTimeout(() => {
      if (job.timer) job.timer = null;
      this.track(this.poll(job));
    }, this.pollMs);
  }

  private async poll(job: Job): Promise<void> {
    if (this.disposed || this.job !== job) return;
    if (Date.now() - job.startedAt > this.jobTimeoutMs) {
      this.patch({ state: 'error', note: 'timeout' });
      this.clearJob();
      return;
    }

    const response = await this.fetchJson(`/jobs/${encodeURIComponent(job.id)}`, undefined, this.probeTimeoutMs * 2);
    if (!response) {
      // Transient: keep polling until the job timeout, the server may just be busy.
      this.schedulePoll();
      return;
    }

    const url = asString(response.url);
    if (response.status === 'ready' && url) {
      await this.install(url, {
        prompt: job.prompt,
        durationS: 0,
        signature: job.signature,
        theme: job.theme,
        state: job.state,
        parts: [],
      }, asString(response.backend) ?? null);
      return;
    }
    if (response.status === 'failed') {
      this.patch({ state: 'error', note: asString(response.error) ?? 'failed' });
      this.clearJob();
      return;
    }

    if (typeof response.progressS === 'number') job.progressS = response.progressS;
    this.schedulePoll();
  }

  private async install(url: string, prompt: MusicPrompt, backend: string | null): Promise<void> {
    const ctx = this.getContext();
    if (!ctx) {
      this.patch({ state: 'error', note: 'audio-locked' });
      this.clearJob();
      return;
    }

    const absolute = this.absolute(url);
    const buffer = await this.fetchAudio(absolute);
    if (!buffer) {
      this.patch({ state: 'error', note: 'fetch-failed' });
      this.clearJob();
      return;
    }

    let decoded: AudioBuffer;
    try {
      decoded = await ctx.decodeAudioData(buffer);
    } catch {
      this.patch({ state: 'error', note: 'decode-failed' });
      this.clearJob();
      return;
    }
    if (this.disposed) return;

    const key = this.keyFor(prompt.theme, prompt.state);
    this.loader.storeBuffer(key, decoded);
    this.takes.add(key);
    this.clearJob();
    this.patch({
      state: 'ready',
      theme: prompt.theme,
      prompt: prompt.prompt,
      backend,
      key,
      note: null,
    });

    // Only take over when the take still matches what the game wants to hear.
    if (this.desired && this.desired.theme === prompt.theme && this.desired.state === prompt.state) {
      this.onTakeReady?.(prompt.theme, prompt.state);
    }
  }

  private absolute(url: string): string {
    if (/^https?:\/\//i.test(url)) return url;
    const base = this.serverUrl ?? '';
    return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
  }

  private clearJob(): void {
    if (!this.job) return;
    if (this.job.timer) clearTimeout(this.job.timer);
    this.job = null;
  }

  private patch(next: Partial<GeneratedMusicStatus>): void {
    this.status = { ...this.status, ...next };
    const signature = JSON.stringify(this.status);
    if (signature === this.lastEmitted) return;
    this.lastEmitted = signature;
    this.onStatusChange?.(this.getStatus());
  }

  private async fetchJson(path: string, init: RequestInit | undefined, timeoutMs: number): Promise<ServeResponse | null> {
    const parsed = await this.fetchWithTimeout(path, init, timeoutMs);
    if (parsed === null) return null;
    const record = asRecord(parsed);
    const response: ServeResponse = {};
    const status = asString(record.status);
    if (status) response.status = status;
    const url = asString(record.url);
    if (url) response.url = url;
    const jobId = asString(record.jobId);
    if (jobId) response.jobId = jobId;
    const backend = asString(record.backend);
    if (backend) response.backend = backend;
    const model = asString(record.model);
    if (model) response.model = model;
    const error = asString(record.error);
    if (error) response.error = error;
    if (typeof record.progressS === 'number') response.progressS = record.progressS;
    return response;
  }

  private async fetchWithTimeout(path: string, init: RequestInit | undefined, timeoutMs: number): Promise<unknown | null> {
    const doFetch = this.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    if (!doFetch) return null;

    const controller = new AbortController();
    this.inflight.add(controller);
    const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs));
    try {
      const response = await doFetch(`${this.serverUrl}${path}`, { ...init, signal: controller.signal });
      if (!response.ok) return null;
      return (await response.json()) as unknown;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      this.inflight.delete(controller);
    }
  }

  private async fetchAudio(url: string): Promise<ArrayBuffer | null> {
    const doFetch = this.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    if (!doFetch) return null;
    const controller = new AbortController();
    this.inflight.add(controller);
    try {
      const response = await doFetch(url, { signal: controller.signal });
      if (!response.ok) return null;
      const type = response.headers.get('content-type')?.toLowerCase() ?? '';
      if (type && !type.startsWith('audio/')) return null;
      return await response.arrayBuffer();
    } catch {
      return null;
    } finally {
      this.inflight.delete(controller);
    }
  }
}
