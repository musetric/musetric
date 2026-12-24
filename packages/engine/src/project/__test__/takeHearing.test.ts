import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { loadCapture } from '../../audioSession/sampleRing.cross.js';
import { type HeardTake } from '../../takeLoudness/protocol.cross.js';
import { type Singer } from '../sungPages.worker.js';
import { createTakeHearing } from '../takeHearing.worker.js';
import { type HeldTake } from '../takePages.worker.js';

const sampleRate = 48_000;
const frameCount = 2 * sampleRate;

const createTake = (takeId: string): HeldTake => ({
  takeId,
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb: 0,
  correctionDb: 0,
  movedFrames: 0,
  runs: [{ startFrame: 0, frameCount, shift: 0 }],
  read: (_, from, to) =>
    Float32Array.from(
      { length: to - from },
      (__, index) =>
        0.1 * Math.sin((2 * Math.PI * 220 * (from + index)) / sampleRate),
    ),
});

const createSinger = (read: Singer['lead']['read']): Singer => ({
  lead: { read },
  layout: { frameCount, pageStarts: [0] },
});

beforeAll(() => {
  loadCapture(
    new WebAssembly.Module(
      readFileSync(
        createRequire(import.meta.url).resolve('@musetric/dsp/capture.wasm'),
      ),
    ),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const listen = (getSinger: () => Singer | undefined) => {
  const heard: HeardTake[] = [];
  const hear = createTakeHearing({
    sampleRate,
    getSinger,
    onHeard: (take) => {
      heard.push(take);
    },
  });
  return { hear, heard };
};

it('tells the loudness of a take whose singer cannot be read', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { hear, heard } = listen(() =>
    createSinger(async () => Promise.reject(new Error('no page'))),
  );
  await hear(createTake('one'), new AbortController().signal);
  expect(heard).toHaveLength(1);
  expect(heard[0].lateSeconds).toBeUndefined();
  expect(heard[0].runs[0].lufs.length).toBeGreaterThan(0);
  expect(errors).toHaveBeenCalledOnce();
});

it('tells nothing of a take that a newer one has replaced', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const { hear, heard } = listen(() => undefined);
  const { signal } = new AbortController();
  await Promise.all([
    hear(createTake('one'), signal),
    hear(createTake('two'), signal),
  ]);
  expect(heard.map((take) => take.takeId)).toEqual(['two']);
  expect(errors).not.toHaveBeenCalled();
});

it('tells nothing once the song is left while the singer is read', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const lifetime = new AbortController();
  const { hear, heard } = listen(() =>
    createSinger(async (_, __, signal) => {
      lifetime.abort();
      signal.throwIfAborted();
      return Promise.reject(new Error('read after the song was left'));
    }),
  );
  await hear(createTake('one'), lifetime.signal);
  expect(heard).toEqual([]);
  expect(errors).not.toHaveBeenCalled();
});
