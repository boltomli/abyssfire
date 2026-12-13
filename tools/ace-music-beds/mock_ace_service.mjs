#!/usr/bin/env node
/**
 * mock_ace_service.mjs — a stand-in for the local ACE Music V1 Flash service.
 *
 * It speaks the same HTTP contract as the real one (docs/API.md) so the sidecar,
 * the bed builder and the tests can be exercised without the 13 GB model:
 *
 *   POST /api/sessions                    → start a song
 *   GET  /api/sessions/{id}               → the session
 *   GET  /api/sessions/{id}/events?since=N → progress + audio windows
 *   GET  /api/sessions/{id}/wav           → the rendered song (48 kHz stereo)
 *   POST /api/sessions/{id}/stop          → stop early, keep what was rendered
 *   GET  /api/sessions/{id}/pcm?start&end → raw float32 chunks
 *   GET  /api/identity, /api/info         → service state
 *
 * The audio is a synthesised tone (not a model), and it "renders" at
 * `speed` × real time so a test can finish in milliseconds.
 *
 * Run standalone:  node tools/ace-music-beds/mock_ace_service.mjs --port 23765
 */

import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';

const SAMPLE_RATE = 48000;

/** Deterministic-ish pseudo random in [0,1) from a string. */
function hashUnit(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

/** Writes a 16-bit stereo WAV buffer. */
function makeWav(frames, sampleRate = SAMPLE_RATE) {
  const buffer = Buffer.alloc(44 + frames * 4);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + frames * 4, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 4, 28);
  buffer.writeUInt16LE(4, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(frames * 4, 40);
  for (let i = 0; i < frames; i++) {
    const t = i / sampleRate;
    const value = Math.sin(2 * Math.PI * 220 * t) * 0.25 * Math.exp(-((i % 48000) / 48000) * 2);
    const s = Math.max(-1, Math.min(1, value));
    buffer.writeInt16LE(Math.round(s * 32767), 44 + i * 4);
    buffer.writeInt16LE(Math.round(s * 32767), 46 + i * 4);
  }
  return buffer;
}

/**
 * Starts the mock service.
 *
 * @param {object} [options]
 * @param {number} [options.port]  port to bind (0 = any free port)
 * @param {number} [options.speed] audio seconds rendered per wall-clock second
 * @returns {Promise<{url:string, port:number, close:() => Promise<void>, sessions:Map<string,object>}>}
 */
export function createMockAceService(options = {}) {
  const port = options.port ?? 0;
  const speed = options.speed ?? 1;
  const sessions = new Map();

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    const send = (status, body, type = 'application/json') => {
      const payload = type === 'application/json' ? JSON.stringify(body) : body;
      res.writeHead(status, { 'content-type': type, 'content-length': Buffer.byteLength(payload) });
      res.end(payload);
    };

    if (req.method === 'GET' && url.pathname === '/api/identity') {
      send(200, { service: 'acemusic', version: '0.1.0-mock' });
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/info') {
      send(200, { readiness: 'ready', busy: sessions.size > 0, running: [...sessions.keys()], queued: [] });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/api/sessions') {
      const chunks = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        let body = {};
        try {
          body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
        } catch {
          body = {};
        }
        const id = randomBytes(16).toString('hex');
        const session = {
          id,
          caption: String(body.caption ?? ''),
          durationS: Math.max(0.08, Number(body.durationS ?? body.duration ?? 30)),
          seed: Number.isFinite(body.seed) ? body.seed : Math.floor(Math.random() * 1e9),
          bpm: Number.isFinite(body.bpm) ? body.bpm : 90,
          timesignature: Number.isFinite(body.timesignature) ? body.timesignature : 4,
          startedAt: Date.now(),
          status: 'running',
          stopped: false,
        };
        sessions.set(id, session);
        send(200, {
          id,
          status: 'running',
          options: body,
          song: { title: session.caption, rating: 0, workspace: 'default' },
          batch: [id],
        });
      });
      return;
    }

    const match = /^\/api\/sessions\/([a-f0-9]+)(\/events|\/wav|\/pcm|\/stop)?$/.exec(url.pathname);
    if (match) {
      const session = sessions.get(match[1]);
      if (!session) {
        send(404, { error: 'unknown session or range' });
        return;
      }
      const rendered = session.stopped
        ? session.renderedSeconds ?? session.durationS
        : Math.min(session.durationS, ((Date.now() - session.startedAt) / 1000) * speed);
      session.renderedSeconds = rendered;

      if (!match[2]) {
        send(200, { id: session.id, status: session.status, options: { caption: session.caption }, song: {} });
        return;
      }

      if (match[2] === '/stop' && req.method === 'POST') {
        session.stopped = true;
        session.status = 'stopped';
        send(200, { id: session.id, status: 'stopped' });
        return;
      }

      if (match[2] === '/events') {
        const since = Number(url.searchParams.get('since') ?? 0);
        const events = [];
        if (1 > since) {
          events.push({ seq: 1, event: 'status', status: 'running', seed: session.seed, elapsed: 0 });
          events.push({
            seq: 2,
            event: 'metadata',
            elapsed: 0.1,
            metadata: {
              bpm: session.bpm,
              keyscale: 'C major',
              timesignature: session.timesignature,
              duration: session.durationS,
              language: 'en',
              caption: session.caption,
            },
          });
        }
        // One audio event per rendered second; seq is stable so "since" works.
        const windows = Math.floor(rendered);
        for (let i = 0; i < windows; i++) {
          const seq = 3 + i;
          if (seq <= since) continue;
          events.push({
            seq,
            event: 'audio',
            start: i * SAMPLE_RATE,
            end: (i + 1) * SAMPLE_RATE,
            sample_rate: SAMPLE_RATE,
            elapsed: (i + 1) / speed,
          });
        }
        const done = rendered >= session.durationS;
        const statusSeq = 100000 + windows;
        if (done && statusSeq > since) {
          events.push({ seq: statusSeq, event: 'status', status: 'complete', samples: Math.round(rendered * SAMPLE_RATE) });
        }
        const status = session.stopped ? 'stopped' : done ? 'complete' : 'running';
        send(200, { events, status });
        return;
      }

      if (match[2] === '/wav') {
        if (rendered <= 0) {
          send(400, { error: 'no audio yet' });
          return;
        }
        send(200, makeWav(Math.round(rendered * SAMPLE_RATE)), 'audio/wav');
        return;
      }

      if (match[2] === '/pcm') {
        const start = Number(url.searchParams.get('start') ?? 0);
        const end = Number(url.searchParams.get('end') ?? 0);
        const frames = Math.max(0, Math.min(end, Math.round(rendered * SAMPLE_RATE)) - start);
        const pcm = Buffer.alloc(frames * 8);
        for (let i = 0; i < frames; i++) {
          const t = (start + i) / SAMPLE_RATE;
          const value = Math.sin(2 * Math.PI * 220 * t) * 0.25;
          pcm.writeFloatLE(value, i * 8);
          pcm.writeFloatLE(value, i * 8 + 4);
        }
        send(200, pcm, 'application/octet-stream');
        return;
      }
    }

    send(404, { error: 'not found' });
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const address = server.address();
      const bound = typeof address === 'object' && address ? address.port : port;
      resolve({
        url: `http://127.0.0.1:${bound}`,
        port: bound,
        sessions,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

// Standalone mode.
if (process.argv[1] && process.argv[1].endsWith('mock_ace_service.mjs')) {
  const portArg = process.argv.indexOf('--port');
  const speedArg = process.argv.indexOf('--speed');
  const port = portArg >= 0 ? Number(process.argv[portArg + 1]) : 23765;
  const speed = speedArg >= 0 ? Number(process.argv[speedArg + 1]) : 1;
  const service = await createMockAceService({ port, speed });
  console.log(`[mock-ace] listening on ${service.url} (speed ${speed}×)`);
}
