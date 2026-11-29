/**
 * Wiring test for the opt-in gate of the generated-music feature.
 *
 * The shipped build must not talk to any local port unless the player asked for
 * it, so this loads a fresh AudioManager singleton with a stubbed `window` and
 * checks what the bridge was configured with. Kept in its own file because the
 * singleton is created once per module graph.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';

const globals = globalThis as unknown as { window?: unknown };

function stubWindow(search: string): void {
  globals.window = {
    location: { search },
    addEventListener(): void { /* unlock gesture listeners */ },
    removeEventListener(): void { /* unlock gesture listeners */ },
  };
}

afterAll(() => {
  delete globals.window;
});

describe('AudioManager generative music wiring', () => {
  it('stays off with no ?mrt parameter (shipped default)', async () => {
    stubWindow('');
    vi.resetModules();
    const { audioManager } = await import('../systems/audio/AudioManager');
    const status = audioManager.getGeneratedMusicStatus();
    expect(status.server).toBeNull();
    expect(status.state).toBe('off');
  });

  it('enables the local default with a bare ?mrt', async () => {
    stubWindow('?mrt');
    vi.resetModules();
    const { audioManager } = await import('../systems/audio/AudioManager');
    expect(audioManager.getGeneratedMusicStatus().server).toBe('http://127.0.0.1:8787');
  });

  it('honours an explicit server and ?mrt=off', async () => {
    stubWindow('?mrt=http%3A%2F%2F192.168.1.9%3A8787');
    vi.resetModules();
    let { audioManager } = await import('../systems/audio/AudioManager');
    expect(audioManager.getGeneratedMusicStatus().server).toBe('http://192.168.1.9:8787');

    stubWindow('?mrt=off');
    vi.resetModules();
    ({ audioManager } = await import('../systems/audio/AudioManager'));
    expect(audioManager.getGeneratedMusicStatus().server).toBeNull();
  });
});
