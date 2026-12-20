import { invoke } from '@tauri-apps/api/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bindFreshTake, cancelFreshTake } from './bindFresh.js';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('fresh take binding', () => {
  it('does not continue to start a take when an IPC response arrives after its deadline', async () => {
    vi.useFakeTimers();
    const reply = Promise.withResolvers<void>();
    vi.mocked(invoke).mockReturnValueOnce(reply.promise);
    let started = false;
    const pending = bindFreshTake('synthetic-nonce', 'synthetic-take').then(
      () => {
        started = true;
      },
    );
    const result = pending.catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toEqual(
      new Error('The fresh take binding failed or timed out'),
    );
    reply.resolve();
    await Promise.resolve();
    expect(started).toBe(false);
  });

  it('does not expose a rejected IPC error', async () => {
    vi.mocked(invoke).mockRejectedValueOnce('sensitive backend detail');
    await expect(
      bindFreshTake('synthetic-nonce', 'synthetic-take'),
    ).rejects.toThrow('The fresh take binding failed or timed out');
  });

  it('reports pending cleanup if cancellation does not answer', async () => {
    vi.useFakeTimers();
    const reply = Promise.withResolvers<void>();
    vi.mocked(invoke).mockReturnValueOnce(reply.promise);
    const pending = cancelFreshTake('synthetic-nonce').catch(
      (error: unknown) => error,
    );
    await vi.advanceTimersByTimeAsync(5000);
    expect(await pending).toEqual(
      new Error('The fresh recording cleanup is pending'),
    );
    reply.resolve();
    await Promise.resolve();
  });
});
