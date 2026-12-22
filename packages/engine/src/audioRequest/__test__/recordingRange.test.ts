import { afterEach, expect, it, vi } from 'vitest';
import { getRecordingRange } from '../recordingRange.worker.js';

afterEach(() => vi.unstubAllGlobals());

it('reads a verified partial response and bypasses the old cache', async () => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(new Uint8Array([2, 3, 4]), {
      status: 206,
      headers: { 'content-range': 'bytes 2-4/8' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const { signal } = new AbortController();
  expect(await getRecordingRange('/piece', { from: 2, to: 5, signal })).toEqual(
    new Uint8Array([2, 3, 4]),
  );
  expect(fetcher).toHaveBeenCalledWith('/piece', {
    cache: 'no-store',
    signal,
    headers: { range: 'bytes=2-4' },
  });
});

it('reads only the requested bytes from a full response and cancels the rest', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new Uint8Array([0, 1, 2]));
      controller.enqueue(new Uint8Array([3, 4, 5]));
    },
    cancel,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(stream, { status: 200 })),
  );
  expect(
    await getRecordingRange('/piece', {
      from: 2,
      to: 5,
      signal: new AbortController().signal,
    }),
  ).toEqual(new Uint8Array([2, 3, 4]));
  expect(cancel).toHaveBeenCalledOnce();
});

it('rejects wrong ranges and truncated bodies without calling them missing', async () => {
  const { signal } = new AbortController();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(new Uint8Array([2]), {
        status: 206,
        headers: { 'content-range': 'bytes 2-2/8' },
      }),
    ),
  );
  await expect(
    getRecordingRange('/piece', { from: 2, to: 5, signal }),
  ).rejects.toThrow('unexpected content range');
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(new Uint8Array([0, 1, 2]), { status: 200 }),
      ),
  );
  await expect(
    getRecordingRange('/piece', { from: 2, to: 5, signal }),
  ).rejects.toThrow('ended before');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(new Uint8Array([2]), {
        status: 206,
        headers: { 'content-range': 'bytes 2-4/8' },
      }),
    ),
  );
  await expect(
    getRecordingRange('/piece', { from: 2, to: 5, signal }),
  ).rejects.toThrow('ended before');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(new Uint8Array([2, 3, 4, 5]), {
        status: 206,
        headers: { 'content-range': 'bytes 2-4/8' },
      }),
    ),
  );
  await expect(
    getRecordingRange('/piece', { from: 2, to: 5, signal }),
  ).rejects.toThrow('exceeded');
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response()));
  await expect(
    getRecordingRange('/piece', { from: 2, to: 5, signal }),
  ).rejects.toThrow('no body');
});

it('cancels an in-progress full response when the request is aborted', async () => {
  const controller = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    start: (streamController) => {
      controller.signal.addEventListener(
        'abort',
        () => {
          streamController.error(controller.signal.reason);
        },
        { once: true },
      );
    },
  });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(stream)));
  const pending = getRecordingRange('/piece', {
    from: 2,
    to: 5,
    signal: controller.signal,
  });
  await Promise.resolve();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});

it('returns missing only for 404 and respects an already aborted request', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(undefined, { status: 404 })),
  );
  expect(
    await getRecordingRange('/piece', {
      from: 0,
      to: 1,
      signal: new AbortController().signal,
    }),
  ).toBeUndefined();
  const controller = new AbortController();
  controller.abort();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(new Uint8Array([1]))),
  );
  await expect(
    getRecordingRange('/piece', { from: 0, to: 1, signal: controller.signal }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});

it('cancels bodies it cannot use', async () => {
  const { signal } = new AbortController();
  for (const status of [404, 500, 206]) {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const response = new Response(body, { status });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
    const pending = getRecordingRange('/piece', { from: 0, to: 1, signal });
    if (status === 404) {
      await expect(pending).resolves.toBeUndefined();
    } else {
      await expect(pending).rejects.toThrow();
    }
    expect(cancel).toHaveBeenCalledOnce();
  }
});

it('preserves the response error if cancellation also fails', async () => {
  const body = new ReadableStream<Uint8Array>({
    cancel: () => {
      throw new Error('cancel failed');
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(body, { status: 500 })),
  );
  await expect(
    getRecordingRange('/piece', {
      from: 0,
      to: 1,
      signal: new AbortController().signal,
    }),
  ).rejects.toMatchObject({
    name: 'AggregateError',
    errors: [
      expect.objectContaining({
        message: 'The recording answered 500 to a range',
      }),
      expect.objectContaining({ message: 'cancel failed' }),
    ],
  });
});

it('preserves abort if it happens while cleaning up a failed read', async () => {
  const controller = new AbortController();
  const body = new ReadableStream<Uint8Array>({
    start: (streamController) => {
      streamController.enqueue(new Uint8Array([0, 1]));
    },
    cancel: () => {
      controller.abort();
      throw new Error('cancel failed');
    },
  });
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      new Response(body, {
        status: 206,
        headers: { 'content-range': 'bytes 0-0/2' },
      }),
    ),
  );
  await expect(
    getRecordingRange('/piece', {
      from: 0,
      to: 1,
      signal: controller.signal,
    }),
  ).rejects.toMatchObject({ name: 'AbortError' });
});
