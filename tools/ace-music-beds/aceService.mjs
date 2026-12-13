/**
 * aceService.mjs — manages the local ACE Music V1 Flash service.
 *
 * The built-in form of the ACE integration (docs/plans/2026-12-13-ace-builtin.md,
 * milestone M3) does not re-implement ACE's installer: the official CLI already
 * does the hard parts. This module only orchestrates it:
 *
 *   acemusic hardware      what the service would pick for this machine
 *   acemusic download      fetch the model weights (the game never ships them)
 *   acemusic service start load the models and serve on 127.0.0.1:23765
 *   acemusic service stop  release them
 *   acemusic ps            print the address in use
 *
 * The binary is looked up where the official installers put it: the app's own
 * resources (the bundled desktop build), the per-user install directory, and
 * PATH. Set ACEMUSIC_BIN to point at a specific one.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

import { DEFAULT_ACE_URL, request, resolveAceConfig } from './aceClient.mjs';

/** The ACE service listens on 23765 and takes the next free port up to 23784. */
export const ACE_PORT_FIRST = 23765;
export const ACE_PORT_LAST = 23784;

/**
 * Places the `acemusic` program may live, most specific first.
 * The macOS/Linux layout is the one the official installer uses; the Windows
 * one mirrors it under LOCALAPPDATA.
 */
export function candidateBinaries(env = process.env, platform = process.platform) {
  const names = platform === 'win32' ? ['acemusic.exe'] : ['acemusic'];
  const found = [];
  if (env.ACEMUSIC_BIN) found.push(env.ACEMUSIC_BIN);
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA;
    if (local) found.push(join(local, 'acemusic', 'acemusic.exe'));
  } else {
    found.push(join(homedir(), '.local', 'share', 'acemusic', 'acemusic'));
  }
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const name of names) found.push(join(dir, name));
  }
  return found;
}

/** Runs the program and collects its output. */
export function runCommand(binary, args, options = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      // Windows needs a shell for a .cmd/.bat launcher (Node refuses it otherwise).
      const useShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(binary);
      child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], cwd: options.cwd, shell: useShell });
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error), spawnError: true });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    let exited = false;
    let exitCode = null;
    let openStreams = 2;
    let grace = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (grace) clearTimeout(grace);
      resolve({ code: exitCode ?? -1, stdout, stderr });
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      options.onStdout?.(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      options.onStderr?.(chunk);
    });
    // A service that daemonises keeps the pipes open, so the end of the
    // streams is not a reliable "the command is done" signal: the exit event
    // is, and the streams are only waited for briefly afterwards.
    const streamEnded = () => {
      openStreams -= 1;
      if (exited && openStreams <= 0) finish();
    };
    child.stdout.on('end', streamEnded);
    child.stderr.on('end', streamEnded);

    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      resolve({ code: -1, stdout, stderr: stderr + String(error?.message ?? error), spawnError: true });
    });

    child.on('exit', (code) => {
      exited = true;
      exitCode = code;
      grace = setTimeout(finish, options.graceMs ?? 1500);
      if (openStreams <= 0) finish();
    });
  });
}

/** True for the addresses the service listens on itself (never a LAN host). */
export function isLocalAddress(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/i.test(String(url ?? ''));
}

/** Pulls an address out of `acemusic ps` output (format varies between versions). */
export function parseAddress(text) {
  const match = String(text ?? '').match(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):(\d{2,5})/i)
    ?? String(text ?? '').match(/(?:127\.0\.0\.1|localhost):(\d{2,5})/i);
  if (!match) return null;
  return 'http://127.0.0.1:' + match[1];
}

/**
 * The local ACE service: where it is, whether it answers, and how to start it.
 */
export class AceService {
  constructor(options = {}) {
    this.binary = options.binary ?? null;
    this.url = options.url ?? DEFAULT_ACE_URL;
    this.password = options.password ?? '';
    this.cookie = options.cookie ?? '';
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.config = resolveAceConfig({
      url: options.url,
      password: options.password,
      cookie: options.cookie,
      insecure: options.insecure,
    });
    this.downloadState = { running: false, log: [], code: null };
    this.startLog = [];
    this.startPromise = null;
  }

  /** The program, if it is installed anywhere we know about. */
  locate() {
    if (this.binary && existsSync(this.binary)) return this.binary;
    for (const candidate of candidateBinaries(this.env, this.platform)) {
      if (candidate && existsSync(candidate)) return candidate;
    }
    return null;
  }

  /** Asks one address whether the service answers, and what it is doing. */
  async probe(address = this.config.base, options = {}) {
    const config = resolveAceConfig({
      url: address,
      password: this.password,
      cookie: this.cookie,
      insecure: this.config.insecure,
    });
    try {
      const response = await request(config, 'GET', '/api/info', { timeoutMs: options.timeoutMs ?? 2500 });
      if (response.status < 200 || response.status >= 300) {
        return { reachable: false, address, readiness: null, busy: false };
      }
      const info = JSON.parse(response.body.toString('utf8') || '{}');
      return {
        reachable: true,
        address,
        readiness: info.readiness ?? 'unknown',
        busy: Boolean(info.busy),
        lmBackend: info.lm_backend ?? null,
        audioBackend: info.audio_backend ?? null,
      };
    } catch {
      return { reachable: false, address, readiness: null, busy: false };
    }
  }

  /** The address the service prints, when the program is installed. */
  async ps() {
    const binary = this.locate();
    if (!binary) return null;
    const result = await runCommand(binary, ['ps']);
    return parseAddress(result.stdout + result.stderr);
  }

  /**
   * The address that answers: the one the program prints, else the default
   * port, else a scan of the range it may have moved to.
   */
  async address() {
    // The usual case is the default port, and asking the program costs a
    // process — so probe that first and only then ask what it prints.
    const local = await this.probe(this.config.base);
    if (local.reachable) return this.config.base;
    const printed = await this.ps();
    if (printed && printed !== this.config.base) {
      const probe = await this.probe(printed);
      if (probe.reachable) return printed;
    }
    // A LAN or public address belongs to somebody else: the port range only
    // applies to the service we manage ourselves.
    if (!isLocalAddress(this.config.base)) return null;
    // The service moves to the next free port, so the range is scanned in
    // parallel: one dropped packet then costs one timeout, not one per port.
    const ports = [];
    for (let port = ACE_PORT_FIRST + 1; port <= ACE_PORT_LAST; port++) ports.push(port);
    const probes = await Promise.all(
      ports.map((port) => this.probe('http://127.0.0.1:' + port, { timeoutMs: 900 })),
    );
    const hit = probes.find((probe) => probe.reachable);
    return hit ? hit.address : null;
  }

  /** Everything the game needs to show the player. */
  async status() {
    const binary = this.locate();
    const address = await this.address();
    const probe = address ? await this.probe(address) : { reachable: false, readiness: null, busy: false };
    return {
      installed: Boolean(binary),
      binary,
      address,
      reachable: probe.reachable,
      readiness: probe.readiness ?? null,
      busy: probe.busy ?? false,
      lmBackend: probe.lmBackend ?? null,
      audioBackend: probe.audioBackend ?? null,
      // The last lines the program printed (it reports the runtime setup and
      // the model loading there), so the panel can show what is happening.
      startLog: this.startLog.slice(-8),
      download: { running: this.downloadState.running, code: this.downloadState.code, log: this.downloadState.log.slice(-8) },
    };
  }

  /** Starts the service and waits until it answers. */
  async start(options = {}) {
    if (!this.startPromise) {
      this.startPromise = this.runStart(options).finally(() => {
        this.startPromise = null;
      });
    }
    return this.startPromise;
  }

  /** The work behind `start()`; one call at a time. */
  async runStart(options = {}) {
    // The first start prepares the Python runtime and loads the models into
    // the GPU, which takes far longer than a later one.
    const timeoutMs = options.timeoutMs ?? 1_800_000;
    const existing = await this.address();
    if (existing) return { started: false, address: existing, alreadyRunning: true };

    const binary = this.locate();
    if (!binary) return { started: false, error: 'not-installed' };

    this.startLog = [];
    // The program blocks until the service answers and loading the models
    // takes minutes, so it runs in the background while we poll for ready.
    let command = null;
    void runCommand(binary, ['service', 'start'], {
      onStdout: (chunk) => this.pushLog(chunk),
    }).then((result) => {
      command = result;
    });

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const address = await this.address();
      if (address) {
        const probe = await this.probe(address);
        if (probe.reachable && probe.readiness === 'ready') {
          return { started: true, address };
        }
      }
      if (command) {
        if (command.spawnError) return { started: false, error: 'spawn-failed', detail: command.stderr };
        if (command.code !== 0) {
          return { started: false, error: 'command-failed', code: command.code, detail: command.stdout + command.stderr };
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    return { started: false, error: 'timeout', detail: this.startLog.join('\n') };
  }

  /** Appends a line to the start log. */
  pushLog(chunk) {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (line.trim()) this.startLog.push(line.trim());
    }
    if (this.startLog.length > 40) this.startLog.shift();
  }

  /** Stops the service (releases the models). */
  async stop() {
    const binary = this.locate();
    if (!binary) return { stopped: false, error: 'not-installed' };
    const result = await runCommand(binary, ['service', 'stop']);
    if (result.spawnError) return { stopped: false, error: 'spawn-failed', detail: result.stderr };
    return { stopped: result.code === 0, code: result.code };
  }

  /** The plan the service would pick for this machine. */
  async hardware() {
    const binary = this.locate();
    if (!binary) return { ok: false, error: 'not-installed' };
    const result = await runCommand(binary, ['hardware']);
    return { ok: result.code === 0, text: (result.stdout + result.stderr).trim() };
  }

  /**
   * Downloads the model weights (13 GB). The game never ships them; this is
   * the same command the official desktop client runs.
   */
  async download(options = {}) {
    const binary = this.locate();
    if (!binary) return { started: false, error: 'not-installed' };
    if (this.downloadState.running) return { started: false, error: 'already-running' };
    this.downloadState = { running: true, log: [], code: null };
    const state = this.downloadState;
    void runCommand(binary, ['download'], {
      onStdout: (chunk) => {
        for (const line of String(chunk).split(/\r?\n/)) {
          if (line.trim()) state.log.push(line.trim());
        }
        options.onLog?.(state.log.slice(-1)[0]);
      },
    }).then((result) => {
      state.running = false;
      state.code = result.code;
    });
    return { started: true };
  }
}
