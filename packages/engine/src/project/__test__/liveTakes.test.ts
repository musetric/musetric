import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/capture';
import { beforeAll, expect, it, vi } from 'vitest';
import { type HeardRun } from '../../takeLoudness/protocol.cross.js';
import { createLiveTakes } from '../liveTakes.worker.js';
import { type HeldTake } from '../takePages.worker.js';

const sampleRate = 10_000;

const createTake = (takeId: string): HeldTake => ({
  takeId,
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb: 0,
  correctionDb: 0,
  movedFrames: 0,
  runs: [],
  read: () => new Float32Array(0),
});

beforeAll(() => {
  initSync({
    module: readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/capture.wasm'),
    ),
  });
});

it('tells once a second how loud a take is, from each place it is sung from', () => {
  const patchLiveTake = vi.fn();
  const told: (HeardRun | undefined)[] = [];
  const live = createLiveTakes({
    audio: { patchLiveTake },
    sampleRate,
    onSung: (heard) => {
      told.push(heard);
    },
  });
  const sing = (takeId: string, startFrame: number, seconds: number) => {
    for (let part = 0; part < seconds * 10; part += 1) {
      const samples = new Float32Array(sampleRate / 10).fill(0.1);
      const offset = part * samples.length;
      live.patchLiveTake({ startFrame, offset, samples }, createTake(takeId));
    }
  };
  sing('first', 0, 2);
  sing('first', 50_000, 1);
  sing('second', 50_000, 1);
  expect(
    told.map((heard) => heard && [heard.songSeconds, heard.lufs.length]),
  ).toEqual([
    undefined,
    [0, 10],
    [0, 20],
    undefined,
    [5, 10],
    undefined,
    [5, 10],
  ]);
  expect(patchLiveTake).toHaveBeenCalledTimes(40);
});
