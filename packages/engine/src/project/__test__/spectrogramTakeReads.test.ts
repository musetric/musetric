import { afterEach, expect, it, vi } from 'vitest';
import { readSpectrogramTakePages } from '../spectrogramTakeReads.worker.js';

afterEach(() => vi.restoreAllMocks());

it('reports a failed request with its source and request identity', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const failed = vi.fn();
  const put = vi.fn();
  readSpectrogramTakePages({
    key: 'voice',
    indices: [5],
    requestId: 7,
    source: { read: async () => Promise.reject(new Error('read failed')) },
    signal: new AbortController().signal,
    isCurrentProject: () => true,
    isCurrentSource: () => true,
    put,
    failed,
  });
  await vi.waitFor(() =>
    expect(failed).toHaveBeenCalledWith({
      key: 'voice',
      index: 5,
      requestId: 7,
    }),
  );
  expect(put).not.toHaveBeenCalled();
});

it('does not report failure or deliver stale data after the project is cancelled', async () => {
  const controller = new AbortController();
  const failed = vi.fn();
  const put = vi.fn();
  const pending = Promise.withResolvers<{
    index: number;
    startFrame: number;
    frameCount: number;
    samples: Float32Array<ArrayBuffer>;
  }>();
  readSpectrogramTakePages({
    key: 'voice',
    indices: [5],
    requestId: 7,
    source: { read: async () => pending.promise },
    signal: controller.signal,
    isCurrentProject: () => true,
    isCurrentSource: () => true,
    put,
    failed,
  });
  controller.abort();
  pending.resolve({
    index: 5,
    startFrame: 0,
    frameCount: 2,
    samples: new Float32Array(2),
  });
  await pending.promise;
  await Promise.resolve();
  await Promise.resolve();
  expect(put).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
});

it('notifies a retry when the source changed before a response arrived', async () => {
  const failed = vi.fn();
  const put = vi.fn();
  readSpectrogramTakePages({
    key: 'voice',
    indices: [5],
    requestId: 7,
    source: {
      read: async () =>
        Promise.resolve({
          index: 5,
          startFrame: 0,
          frameCount: 2,
          samples: new Float32Array(2),
        }),
    },
    signal: new AbortController().signal,
    isCurrentProject: () => true,
    isCurrentSource: () => false,
    put,
    failed,
  });
  await vi.waitFor(() =>
    expect(failed).toHaveBeenCalledWith({
      key: 'voice',
      index: 5,
      requestId: 7,
    }),
  );
  expect(put).not.toHaveBeenCalled();
});
