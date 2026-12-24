import { setImmediate } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMicrophoneReading } from '../microphoneReading.worker.js';
import {
  timedChunksChannel,
  type TimedMicrophoneChunk,
} from '../protocol.cross.js';
import { type CapturedChunk } from '../timedChunkPusher.cross.js';
import { rate } from './timedMicrophone.fixtures.js';

const chunkFrames = 480;
const chunkMs = 10;
const deliveryMs = 12;
const pageAheadMs = 90_000;
const heardOffset = 3;
const renderAhead = 0.02;
const startMs = 700;
const warmupChunks = 30;
const quickRoundTrip = Math.round(
  (renderAhead + (deliveryMs + 150) / 1000) * rate,
);

afterEach(() => {
  vi.restoreAllMocks();
});

const toAudioData = (stampMs: number, channels: number[]) => {
  const data: Partial<AudioData> = {
    timestamp: stampMs * 1000,
    sampleRate: rate,
    numberOfFrames: chunkFrames,
    numberOfChannels: channels.length,
    copyTo: (target, options) => {
      if (target instanceof Float32Array) {
        target.fill(channels[options.planeIndex]);
      }
    },
    close: vi.fn(),
  };
  // eslint-disable-next-line @typescript-eslint/consistent-type-assertions
  return data as AudioData;
};

const openReading = () => {
  const played: TimedMicrophoneChunk[] = [];
  const captured: CapturedChunk[] = [];
  const roundTrips: number[] = [];
  const failures: string[] = [];
  const asked: number[] = [];
  const cancelled = vi.fn();
  const now = vi.spyOn(performance, 'now').mockReturnValue(startMs);
  let taken = Promise.withResolvers<void>();
  const track =
    Promise.withResolvers<ReadableStreamDefaultController<AudioData>>();
  const readable = new ReadableStream<AudioData>({
    start: track.resolve,
    cancel: cancelled,
  });
  const chunks = new MessageChannel();
  timedChunksChannel.inbound(chunks.port2).bindHandlers({
    push: (chunk: TimedMicrophoneChunk) => {
      played.push(chunk);
    },
  });
  const reading = createMicrophoneReading(
    {
      methods: {
        askPageTime: (message) => {
          asked.push(message.askedAt);
        },
        captured: (chunk) => {
          captured.push(chunk);
          taken.resolve();
        },
        roundTrip: (message) => roundTrips.push(message.frameCount),
        failed: (message) => failures.push(message.reason),
      },
    },
    { readable, chunks: chunks.port1, contextSampleRate: rate },
  );
  const queue = async (stampMs: number) => {
    (await track.promise).enqueue(toAudioData(stampMs, [0.5]));
  };
  const give = async (index: number, channels = [0.5]) => {
    const capturedMs = startMs + index * chunkMs;
    now.mockReturnValue(capturedMs + deliveryMs);
    taken = Promise.withResolvers<void>();
    (await track.promise).enqueue(toAudioData(capturedMs, channels));
    await taken.promise;
  };
  const answerPageTime = async () => {
    for (const askedAt of asked) {
      reading.tellPageTime({ askedAt, pageMs: askedAt + pageAheadMs });
    }
    await setImmediate();
  };
  return {
    reading,
    played,
    captured,
    roundTrips,
    failures,
    cancelled,
    track: track.promise,
    queue,
    give,
    answerPageTime,
  };
};

const pageMsOf = (index: number) => pageAheadMs + startMs + index * chunkMs;

const expectPlayed = (
  opened: ReturnType<typeof openReading>,
  from: number,
  to: number,
) => {
  const { played, roundTrips } = opened;
  expect(played.map((chunk) => chunk.frame)).toEqual(
    Array.from(
      { length: to - from },
      (_, index) => (from + index) * chunkFrames,
    ),
  );
  for (const chunk of played) {
    const index = chunk.frame / chunkFrames;
    const heardFrame = (pageMsOf(index) / 1000 + heardOffset) * rate;
    expect(chunk.at - heardFrame).toBeCloseTo(roundTrips[0], 4);
  }
};

const whenPlayed = async (played: unknown[], count: number) =>
  vi.waitFor(() => {
    expect(played).toHaveLength(count);
  });

describe('reading the microphone in a worker', () => {
  it('goes on without a word from the page', async () => {
    const opened = openReading();
    await opened.answerPageTime();
    opened.reading.setClock({ renderAhead, heardOffset });
    for (let index = 0; index < 150; index += 1) {
      await opened.give(index);
    }
    await whenPlayed(opened.played, 150 - warmupChunks);
    expect(opened.roundTrips).toEqual([quickRoundTrip]);
    expectPlayed(opened, warmupChunks, 150);
  });

  it('leaves out what waited for the worker to start', async () => {
    const opened = openReading();
    for (const agoMs of [90, 80, 70]) {
      await opened.queue(pageAheadMs + startMs - agoMs);
    }
    for (const agoMs of [60, 50, 40]) {
      await opened.queue(startMs - agoMs);
    }
    await opened.answerPageTime();
    opened.reading.setClock({ renderAhead, heardOffset });
    for (let index = 0; index < 50; index += 1) {
      await opened.give(index);
    }
    await whenPlayed(opened.played, 50 - warmupChunks);
    expectPlayed(opened, warmupChunks, 50);
    expect(opened.captured.map((chunk) => chunk.startMs)).toEqual(
      Array.from({ length: 50 }, (_, index) => pageMsOf(index)),
    );
    expect(opened.roundTrips).toEqual([quickRoundTrip]);
  });

  it('leaves the place of lost chunks empty', async () => {
    const opened = openReading();
    await opened.answerPageTime();
    opened.reading.setClock({ renderAhead, heardOffset });
    const given = Array.from({ length: 60 }, (_, index) =>
      index < 40 ? index : index + 25,
    );
    for (const index of given) {
      await opened.give(index);
    }
    await whenPlayed(opened.played, 60 - warmupChunks);
    expect(opened.played.map((chunk) => chunk.frame)).toEqual(
      given.slice(warmupChunks).map((index) => index * chunkFrames),
    );
  });

  it('plays nothing before the clock of the output is known', async () => {
    const opened = openReading();
    await opened.answerPageTime();
    for (let index = 0; index < 60; index += 1) {
      await opened.give(index);
    }
    opened.reading.setClock({ renderAhead, heardOffset });
    await opened.give(60);
    await whenPlayed(opened.played, 1);
    expectPlayed(opened, 60, 61);
  });

  it('reads the mean of the channels', async () => {
    const opened = openReading();
    await opened.answerPageTime();
    await opened.give(0, [0.5, 0.25]);
    expect(opened.captured[0].samples).toEqual(
      new Float32Array(chunkFrames).fill(0.375),
    );
  });

  it('tells the page why the track cannot be read', async () => {
    const opened = openReading();
    await opened.answerPageTime();
    (await opened.track).error(new Error('The track is gone'));
    await vi.waitFor(() => {
      expect(opened.failures).toEqual(['The track is gone']);
    });
  });

  it('lets the track go when it is closed', async () => {
    const opened = openReading();
    await opened.answerPageTime();
    await opened.reading.close();
    expect(opened.cancelled).toHaveBeenCalledOnce();
    expect(opened.failures).toEqual([]);
  });
});
