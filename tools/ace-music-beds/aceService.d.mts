export interface AceServiceOptions {
  binary?: string | null;
  url?: string;
  password?: string;
  cookie?: string;
  insecure?: boolean | string;
  env?: NodeJS.ProcessEnv;
  platform?: string;
}

export interface AceProbe {
  reachable: boolean;
  address: string;
  readiness: string | null;
  busy: boolean;
  lmBackend?: string | null;
  audioBackend?: string | null;
}

export interface AceStatus {
  installed: boolean;
  binary: string | null;
  address: string | null;
  reachable: boolean;
  readiness: string | null;
  busy: boolean;
  lmBackend: string | null;
  audioBackend: string | null;
  /** The last lines the program printed while it was starting. */
  startLog: string[];
  download: { running: boolean; code: number | null; log: string[] };
}

export interface AceStartResult {
  started: boolean;
  address?: string;
  alreadyRunning?: boolean;
  error?: string;
  detail?: string;
}

export const ACE_PORT_FIRST: number;
export const ACE_PORT_LAST: number;

export function candidateBinaries(env?: NodeJS.ProcessEnv, platform?: string): string[];
export function runCommand(
  binary: string,
  args: string[],
  options?: { cwd?: string; onStdout?: (chunk: string) => void; onStderr?: (chunk: string) => void },
): Promise<{ code: number; stdout: string; stderr: string; spawnError?: boolean }>;
export function parseAddress(text: string): string | null;
export function isLocalAddress(url: string): boolean;

export class AceService {
  constructor(options?: AceServiceOptions);
  binary: string | null;
  url: string;
  password: string;
  cookie: string;
  locate(): string | null;
  probe(address?: string): Promise<AceProbe>;
  ps(): Promise<string | null>;
  address(): Promise<string | null>;
  status(): Promise<AceStatus>;
  start(options?: { timeoutMs?: number }): Promise<AceStartResult>;
  stop(): Promise<{ stopped: boolean; code?: number; error?: string; detail?: string }>;
  hardware(): Promise<{ ok: boolean; text: string; error?: string }>;
  download(options?: { onLog?: (line: string) => void }): Promise<{ started: boolean; error?: string }>;
}
