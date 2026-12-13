/**
 * aceService.ts — client for the local ACE Music service.
 *
 * ACE Music V1 Flash is a separate program; the game never talks to it
 * directly. Our sidecar (tools/mrt-music-server, `--ace`) owns the service and
 * exposes a small HTTP contract for it:
 *
 *   GET  /ace/status    → is the program installed, is the service up
 *   GET  /ace/hardware  → the plan the service would pick for this machine
 *   POST /ace/start     → start the service (the models load in the background)
 *   POST /ace/stop      → stop it (releases the models)
 *   POST /ace/download  → fetch the model weights (13 GB; never shipped)
 *
 * Everything here is optional: with no sidecar the game keeps playing the
 * shipped bed pack and the procedural score, and the panel says so.
 */

export interface AceServiceDownload {
  running: boolean;
  code: number | null;
  log: string[];
}

export interface AceServiceStatus {
  /** The `acemusic` program was found. */
  installed: boolean;
  binary: string | null;
  /** The address the service answers on (it moves when 23765 is taken). */
  address: string | null;
  reachable: boolean;
  /** 'ready' | 'loading' | … */
  readiness: string | null;
  busy: boolean;
  lmBackend: string | null;
  audioBackend: string | null;
  /** What the program printed while it was starting (runtime setup, loading). */
  startLog: string[];
  download: AceServiceDownload;
}

export interface AceServiceAction {
  started?: boolean;
  stopped?: boolean;
  alreadyRunning?: boolean;
  error?: string;
  detail?: string;
  code?: number;
}

export interface AceHardware {
  ok: boolean;
  text: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null;
}

function asBool(value: unknown): boolean {
  return value === true;
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Narrow the sidecar's answer into a status snapshot. */
export function parseAceStatus(payload: unknown): AceServiceStatus {
  const record = asRecord(payload);
  const download = asRecord(record.download);
  const lines = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((line): line is string => typeof line === 'string') : [];
  const log = lines(download.log);
  const startLog = lines(record.startLog);
  return {
    installed: asBool(record.installed),
    binary: asString(record.binary),
    address: asString(record.address),
    reachable: asBool(record.reachable),
    readiness: asString(record.readiness),
    busy: asBool(record.busy),
    lmBackend: asString(record.lmBackend),
    audioBackend: asString(record.audioBackend),
    startLog,
    download: {
      running: asBool(download.running),
      code: asNumber(download.code),
      log,
    },
  };
}

export interface AceServiceClientOptions {
  /** The music sidecar; null disables the whole thing. */
  serverUrl: string | null;
  fetchImpl?: typeof fetch;
  /** Timeout for the short requests (status, start, stop). */
  timeoutMs?: number;
}

/**
 * Talks to the sidecar about the ACE service.
 *
 * The start request is the slow one (the models take minutes to load), so the
 * caller should not await it before refreshing the status — the service reports
 * 'loading' while it warms up.
 */
export class AceServiceClient {
  private readonly serverUrl: string | null;
  private readonly fetchImpl: typeof fetch | undefined;
  private readonly timeoutMs: number;

  constructor(options: AceServiceClientOptions) {
    this.serverUrl = options.serverUrl;
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs ?? 4000;
  }

  /** True when a sidecar is configured (it still has to be running). */
  get available(): boolean {
    return this.serverUrl !== null;
  }

  async status(): Promise<AceServiceStatus | null> {
    const payload = await this.request('/ace/status', undefined, this.timeoutMs);
    return payload === null ? null : parseAceStatus(payload);
  }

  async hardware(): Promise<AceHardware | null> {
    const payload = await this.request('/ace/hardware', undefined, 30_000);
    if (payload === null) return null;
    const record = asRecord(payload);
    return { ok: asBool(record.ok), text: asString(record.text) ?? '' };
  }

  /**
   * Starts the service. This one is slow: the program prepares its runtime
   * and loads the models first, which takes minutes on a fresh machine.
   */
  async start(): Promise<AceServiceAction | null> {
    // The first start prepares the Python runtime and loads the models, so
    // this call can stay open for a long time.
    const payload = await this.request('/ace/start', { method: 'POST' }, 35 * 60_000);
    return payload === null ? null : this.parseAction(payload);
  }

  async stop(): Promise<AceServiceAction | null> {
    const payload = await this.request('/ace/stop', { method: 'POST' }, 60_000);
    return payload === null ? null : this.parseAction(payload);
  }

  async download(): Promise<AceServiceAction | null> {
    const payload = await this.request('/ace/download', { method: 'POST' }, this.timeoutMs);
    return payload === null ? null : this.parseAction(payload);
  }

  private parseAction(payload: unknown): AceServiceAction {
    const record = asRecord(payload);
    const action: AceServiceAction = {};
    if (typeof record.started === 'boolean') action.started = record.started;
    if (typeof record.stopped === 'boolean') action.stopped = record.stopped;
    if (typeof record.alreadyRunning === 'boolean') action.alreadyRunning = record.alreadyRunning;
    const error = asString(record.error);
    if (error) action.error = error;
    const detail = asString(record.detail);
    if (detail) action.detail = detail;
    const code = asNumber(record.code);
    if (code !== null) action.code = code;
    return action;
  }

  private async request(path: string, init: RequestInit | undefined, timeoutMs: number): Promise<unknown | null> {
    const doFetch = this.fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined);
    if (!doFetch || !this.serverUrl) return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(`${this.serverUrl}${path}`, { ...init, signal: controller.signal });
      if (!response.ok) return null;
      return (await response.json()) as unknown;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
