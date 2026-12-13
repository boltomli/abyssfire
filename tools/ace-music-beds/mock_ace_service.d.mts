/** Type declarations for the mock ACE service (tools/ace-music-beds/mock_ace_service.mjs). */

export interface MockAceService {
  /** Base URL of the mock service. */
  url: string;
  /** Port the mock bound to. */
  port: number;
  /** Sessions the mock has created. */
  sessions: Map<string, unknown>;
  /** Stops the mock service. */
  close: () => Promise<void>;
}

export function createMockAceService(options?: {
  port?: number;
  speed?: number;
}): Promise<MockAceService>;
