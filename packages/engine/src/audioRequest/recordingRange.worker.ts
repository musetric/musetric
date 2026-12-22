type Slice = {
  from: number;
  to: number;
  signal: AbortSignal;
  exact: boolean;
};

const consume = async (
  reader: ReadableStreamDefaultReader<Uint8Array>,
  slice: Slice,
): Promise<Uint8Array<ArrayBuffer>> => {
  const { from, to, signal, exact } = slice;
  const result = new Uint8Array(to - from);
  let position = 0;
  let written = 0;
  while (exact || written < result.length) {
    const { done, value } = await reader.read();
    signal.throwIfAborted();
    if (done) {
      if (written !== result.length) {
        throw new Error(
          'The recording response ended before the requested range',
        );
      }
      return result;
    }
    if (exact && position + value.length > to) {
      throw new Error('The recording response exceeded the requested range');
    }
    const first = Math.max(0, from - position);
    const last = Math.min(value.length, to - position);
    if (last > first) {
      result.set(value.subarray(first, last), written);
      written += last - first;
    }
    position += value.length;
  }
  return result;
};

const readSlice = async (
  response: Response,
  slice: Slice,
): Promise<Uint8Array<ArrayBuffer>> => {
  if (!response.body) {
    throw new Error('The recording response has no body');
  }
  slice.signal.throwIfAborted();
  const reader = response.body.getReader();
  try {
    const result = await consume(reader, slice);
    await reader.cancel();
    return result;
  } catch (error) {
    if (!slice.signal.aborted) {
      try {
        await reader.cancel();
      } catch (cleanup) {
        slice.signal.throwIfAborted();
        throw new AggregateError(
          [error, cleanup],
          'The recording response could not be cancelled',
          { cause: cleanup },
        );
      }
    }
    slice.signal.throwIfAborted();
    throw error;
  } finally {
    reader.releaseLock();
  }
};

const rejectResponse = async (
  response: Response,
  signal: AbortSignal,
  error: Error,
): Promise<never> => {
  try {
    await response.body?.cancel();
  } catch (cleanup) {
    signal.throwIfAborted();
    throw new AggregateError(
      [error, cleanup],
      'The recording response could not be cancelled',
      { cause: cleanup },
    );
  }
  signal.throwIfAborted();
  throw error;
};

type RecordingRange = {
  from: number;
  to: number;
  signal: AbortSignal;
};

export const getRecordingRange = async (
  url: string,
  range: RecordingRange,
): Promise<Uint8Array<ArrayBuffer> | undefined> => {
  const { from, to, signal } = range;
  const response = await fetch(url, {
    cache: 'no-store',
    signal,
    headers: { range: `bytes=${String(from)}-${String(to - 1)}` },
  });
  if (response.status === 404) {
    try {
      await response.body?.cancel();
    } catch (error) {
      signal.throwIfAborted();
      throw error;
    }
    signal.throwIfAborted();
    return undefined;
  }
  if (response.status === 200) {
    return await readSlice(response, { from, to, signal, exact: false });
  }
  if (response.status !== 206) {
    return await rejectResponse(
      response,
      signal,
      new Error(`The recording answered ${String(response.status)} to a range`),
    );
  }
  const contentRange = response.headers.get('content-range');
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(contentRange ?? '');
  if (
    !match ||
    Number(match[1]) !== from ||
    Number(match[2]) !== to - 1 ||
    Number(match[3]) < to
  ) {
    return await rejectResponse(
      response,
      signal,
      new Error('The recording response has an unexpected content range'),
    );
  }
  return await readSlice(response, {
    from: 0,
    to: to - from,
    signal,
    exact: true,
  });
};
