/**
 * aceClient.mjs — a small client for a local ACE Music V1 Flash service.
 *
 * ACE (https://github.com/boltomli/ACE-Music-V1-Flash, branch local/lan-entry)
 * answers HTTP on 127.0.0.1:23765 (docs/API.md):
 *
 *   POST /api/sessions                    → start a song (caption, duration, seed, …)
 *   GET  /api/sessions/{id}/events?since=N → progress, metadata and audio windows
 *   GET  /api/sessions/{id}/wav           → the rendered song (48 kHz stereo WAV)
 *   POST /api/sessions/{id}/stop          → end it early, keeping what was rendered
 *   GET  /api/sessions/{id}/pcm?start&end → raw float32 chunks (the streaming path)
 *
 * The branch's LAN entry (lan-serve.py) puts a password cookie and TLS in front
 * of that service, so this client also knows how to build the cookie and how to
 * accept the self-signed certificate the entry uses.
 *
 * Two budgets matter for the game:
 *
 *   - a *complete* generation has to finish in under three minutes, so a take is
 *     stopped at the deadline and whatever was rendered is kept;
 *   - a *stream* has no limit, so the PCM path never applies one.
 *
 * Used by the sidecar (tools/mrt-music-server) for live takes and by
 * prepare_ace_beds.mjs for the shipped bed pack.
 */

import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

/** Where the ACE service listens by default (docs/API.md). */
export const DEFAULT_ACE_URL = 'http://127.0.0.1:23765';

/** ACE renders and plays 48 kHz stereo. */
export const ACE_SAMPLE_RATE = 48000;

/**
 * Wall-clock budget for one *complete* generation. The brief is "under three
 * minutes", so the default stops a take at 170 s and keeps the partial render.
 */
export const DEFAULT_BUDGET_MS = 170_000;

/** How often the event stream is polled while a take renders. */
export const DEFAULT_POLL_MS = 700;

/** Longest take we ever ask for in one go (ACE allows up to 600 s). */
export const MAX_TAKE_SECONDS = 600;

/**
 * Cookie token the LAN entry expects. lan-serve.py derives it from the local
 * password: sha256("acemusic-lan:" + password), first 32 hex characters.
 */
export function lanCookieToken(password) {
  return createHash('sha256').update(`acemusic-lan:${password}`).digest('hex').slice(0, 32);
}

/**
 * Normalises the connection settings.
 *
 * @param {object} options
 * @param {string} [options.url]      service base URL
 * @param {string} [options.password] LAN entry password (turned into the cookie)
 * @param {string} [options.cookie]   LAN entry cookie token (used as-is)
 * @param {boolean|string} [options.insecure] accept a self-signed certificate
 */
export function resolveAceConfig(options = {}) {
  const raw = String(options.url ?? DEFAULT_ACE_URL).trim();
  const withScheme = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
  const base = withScheme.replace(/\/+$/, '');
  const token = options.cookie
    ? String(options.cookie).trim()
    : options.password
      ? lanCookieToken(String(options.password))
      : '';
  return {
    base,
    cookie: token ? `acemusic_lan=${token}` : '',
    insecure: options.insecure === true || /^(1|true|yes)$/i.test(String(options.insecure ?? '')),
  };
}

/** Sleep helper (the client is a plain Node module, no timers API needed). */
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * One HTTP request against the ACE service.
 *
 * @returns {Promise<{status:number, headers:Record<string,string>, body:Buffer}>}
 */
export function request(config, method, path, options = {}) {
  const { body, headers = {}, timeoutMs = 30000 } = options;
  const url = new URL(path, `${config.base}/`);
  const lib = url.protocol === 'https:' ? https : http;
  const requestHeaders = { accept: '*/*', ...headers };
  if (config.cookie) requestHeaders.cookie = config.cookie;
  if (body !== undefined && requestHeaders['content-type'] === undefined) {
    requestHeaders['content-type'] = 'application/json';
  }

  return new Promise((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method,
        headers: requestHeaders,
        // The LAN entry uses a self-signed certificate; opt in explicitly.
        rejectUnauthorized: config.insecure ? false : undefined,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const flat = {};
          for (const [key, value] of Object.entries(res.headers)) {
            flat[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
          }
          resolve({ status: res.statusCode ?? 0, headers: flat, body: Buffer.concat(chunks) });
        });
        res.on('error', reject);
      },
    );
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`ace request timed out after ${timeoutMs} ms`));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** JSON request helper; throws on a non-2xx answer. */
async function jsonRequest(config, method, path, payload, timeoutMs) {
  const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload), 'utf8');
  const response = await request(config, method, path, { body, timeoutMs });
  let parsed = null;
  try {
    parsed = response.body.length ? JSON.parse(response.body.toString('utf8')) : null;
  } catch {
    parsed = null;
  }
  if (response.status < 200 || response.status >= 300) {
    const message = parsed && typeof parsed.error === 'string' ? parsed.error : `HTTP ${response.status}`;
    throw new Error(`ace ${method} ${path} failed: ${message}`);
  }
  return parsed ?? {};
}

/** True when the service answers (used as the sidecar's health check). */
export async function ping(config, timeoutMs = 1500) {
  const response = await request(config, 'GET', '/api/identity', { timeoutMs });
  return response.status >= 200 && response.status < 300;
}

/**
 * Starts a song. Only `caption` is required; an empty `lyrics` makes it
 * instrumental, and `streaming` keeps the audio coming as it is rendered.
 */
export async function createSession(config, options) {
  const {
    caption,
    durationS,
    seed,
    bpm,
    timesignature,
    keyscale,
    timeoutMs = 30000,
  } = options;
  const payload = {
    caption,
    lyrics: '',
    duration: Math.max(0.08, Math.min(MAX_TAKE_SECONDS, Number(durationS) || 30)),
    streaming: true,
  };
  if (Number.isFinite(seed)) payload.seed = Math.trunc(seed);
  if (Number.isFinite(bpm)) payload.bpm = bpm;
  if (Number.isFinite(timesignature)) payload.timesignature = timesignature;
  if (keyscale) payload.keyscale = keyscale;
  const session = await jsonRequest(config, 'POST', '/api/sessions', payload, timeoutMs);
  if (!session || typeof session.id !== 'string') {
    throw new Error('ace did not return a session id');
  }
  return session;
}

/** The session object (status, options, song). */
export function getSession(config, id, timeoutMs = 10000) {
  return jsonRequest(config, 'GET', `/api/sessions/${encodeURIComponent(id)}`, undefined, timeoutMs);
}

/** Events after `since` plus the current status. */
export function getEvents(config, id, since = 0, timeoutMs = 15000) {
  return jsonRequest(
    config,
    'GET',
    `/api/sessions/${encodeURIComponent(id)}/events?since=${Math.max(0, Math.trunc(since))}`,
    undefined,
    timeoutMs,
  );
}

/** Ends a song early; what was rendered is kept. */
export async function stopSession(config, id, timeoutMs = 10000) {
  try {
    return await jsonRequest(config, 'POST', `/api/sessions/${encodeURIComponent(id)}/stop`, {}, timeoutMs);
  } catch {
    return null;
  }
}

/** The rendered song as 48 kHz stereo WAV. */
export async function fetchWav(config, id, timeoutMs = 120000) {
  const response = await request(config, 'GET', `/api/sessions/${encodeURIComponent(id)}/wav`, { timeoutMs });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`ace wav failed: HTTP ${response.status}`);
  }
  if (!response.body.length) throw new Error('ace wav is empty');
  return response.body;
}

/**
 * Raw float32 stereo PCM for a sample window — the streaming path. No budget:
 * a stream may run as long as the player listens.
 */
export async function fetchPcm(config, id, start, end, timeoutMs = 30000) {
  const path = `/api/sessions/${encodeURIComponent(id)}/pcm?start=${Math.trunc(start)}&end=${Math.trunc(end)}`;
  const response = await request(config, 'GET', path, { timeoutMs });
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`ace pcm failed: HTTP ${response.status}`);
  }
  return response.body;
}

/**
 * Reads the header of a RIFF/WAVE buffer.
 *
 * @returns {{sampleRate:number, channels:number, bitsPerSample:number, frames:number}}
 */
export function readWavHeader(buffer) {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('not a RIFF/WAVE buffer');
  }
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bitsPerSample = 0;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === 'fmt ') {
      channels = buffer.readUInt16LE(body + 2);
      sampleRate = buffer.readUInt32LE(body + 4);
      bitsPerSample = buffer.readUInt16LE(body + 14);
    } else if (id === 'data') {
      dataSize = Math.min(size, buffer.length - body);
    }
    offset = body + size + (size % 2);
  }
  const bytesPerFrame = Math.max(1, (channels * bitsPerSample) / 8);
  return { sampleRate, channels, bitsPerSample, frames: Math.floor(dataSize / bytesPerFrame) };
}

/**
 * Renders one take and returns it as a WAV buffer.
 *
 * The take is stopped when the budget runs out; whatever was rendered is kept
 * and the result is flagged as `truncated`. That is what keeps a *complete*
 * generation under three minutes on any machine, while a streaming session (see
 * `fetchPcm`) stays unlimited.
 *
 * @param {object} config      from `resolveAceConfig`
 * @param {object} options
 * @param {string} options.caption
 * @param {number} options.durationS
 * @param {number} [options.seed]
 * @param {number} [options.budgetMs]
 * @param {number} [options.pollMs]
 * @param {(progress: {seconds:number, status:string, metadata:object|null}) => void} [options.onProgress]
 */
export async function renderTake(config, options) {
  const {
    caption,
    durationS,
    seed,
    budgetMs = DEFAULT_BUDGET_MS,
    pollMs = DEFAULT_POLL_MS,
    onProgress,
    bpm,
    timesignature,
    keyscale,
  } = options;

  const started = Date.now();
  const session = await createSession(config, { caption, durationS, seed, bpm, timesignature, keyscale });
  const id = session.id;

  let since = 0;
  let samples = 0;
  let metadata = null;
  let status = typeof session.status === 'string' ? session.status : 'queued';
  let truncated = false;
  let failure = null;

  while (true) {
    const page = await getEvents(config, id, since);
    const events = Array.isArray(page?.events) ? page.events : [];
    for (const event of events) {
      if (typeof event?.seq === 'number') since = Math.max(since, event.seq);
      if (event?.event === 'audio') samples = Math.max(samples, Number(event.end) || 0);
      else if (event?.event === 'metadata') metadata = event.metadata ?? metadata;
      else if (event?.event === 'error') failure = String(event.message ?? 'ace error');
    }
    if (typeof page?.status === 'string') status = page.status;
    onProgress?.({ seconds: samples / ACE_SAMPLE_RATE, status, metadata });

    if (failure) throw new Error(failure);
    if (status === 'complete' || status === 'failed' || status === 'stopped') break;

    if (Date.now() - started >= budgetMs) {
      // Out of budget: stop the song and keep what was rendered.
      truncated = true;
      await stopSession(config, id);
      const tail = await getEvents(config, id, since).catch(() => null);
      if (tail) {
        for (const event of Array.isArray(tail.events) ? tail.events : []) {
          if (typeof event?.seq === 'number') since = Math.max(since, event.seq);
          if (event?.event === 'audio') samples = Math.max(samples, Number(event.end) || 0);
        }
        if (typeof tail.status === 'string') status = tail.status;
      }
      break;
    }

    await sleep(pollMs);
  }

  if (status === 'failed') throw new Error('ace generation failed');
  const wav = await fetchWav(config, id);
  return {
    id,
    wav,
    seconds: samples / ACE_SAMPLE_RATE,
    truncated,
    elapsedMs: Date.now() - started,
    metadata,
    seed,
    status,
    caption,
  };
}
