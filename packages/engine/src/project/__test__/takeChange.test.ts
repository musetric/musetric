import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/stretch';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { createPageWindow } from '../pageWindow.worker.js';
import { changeTake, type TakeChange } from '../takeChange.cross.js';
import { changeStoredTake } from '../takeChange.worker.js';
import { createTakeChanges } from '../takeChanges.worker.js';
import { createTakeTracks, type TakeSource } from '../takeTracks.worker.js';

const rate = 48000;

const source: TakeSource = {
  key: 'blob:piece',
  takeId: 'take',
  songStartFrame: 0,
  tempo: 1,
  transpose: 0,
  octave: 0,
  gainDb: 12,
  correctionDb: 0,
  frameCount: rate,
  pageStarts: [0],
  read: async () => Promise.reject(new Error('No page is read here')),
};

const refuse = (status: number) => {
  const refusal = new AxiosError('refused', undefined, undefined, undefined, {
    status,
    statusText: '',
    data: undefined,
    headers: {},
    config: { headers: new AxiosHeaders() },
  });
  vi.spyOn(axios, 'request').mockRejectedValue(refusal);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
};

const changeOctave = async () => {
  const set: TakeChange[] = [];
  const settled: string[] = [];
  const audio = {
    changeTake: (_takeId: string, change: TakeChange) => {
      set.push(change);
      return { octave: 0, gainDb: 12 };
    },
    settleTake: (takeId: string) => {
      settled.push(takeId);
    },
  };
  const take = { projectId: 1, recordingId: 2, takeId: 'take' };
  const outcome = await changeStoredTake(audio, take, { octave: 1 });
  expect(settled).toEqual(['take']);
  return { set, outcome };
};

afterEach(() => {
  vi.restoreAllMocks();
});

it('keeps the pages of a take whose octave and gain change', () => {
  initSync({
    module: readFileSync(
      createRequire(import.meta.url).resolve('@musetric/dsp/stretch.wasm'),
    ),
  });
  const takes = createTakeTracks({
    sources: [source],
    sampleRate: rate,
    pageWindow: createPageWindow(rate),
  });
  const [before] = takes.layouts();

  const change = { octave: -1, gainDb: 6 };
  takes.set([changeTake(source, change)]);

  expect(takes.waiting()).toEqual([]);
  expect(takes.layouts()).toEqual([{ ...before, ...change, correctionDb: -6 }]);
});

it('gives a take its values back when the host refuses a change', async () => {
  const before = { octave: 0, gainDb: 12 };
  refuse(409);
  expect(await changeOctave()).toEqual({
    set: [{ octave: 1 }, before],
    outcome: { status: 'failed' },
  });
  refuse(404);
  expect(await changeOctave()).toEqual({
    set: [{ octave: 1 }, before],
    outcome: { status: 'missing' },
  });
});

it('lays a change over a list that was asked for before the host had it', () => {
  const changes = createTakeChanges();
  changes.keep('take', { octave: 1 });
  const endFirstReading = changes.startReading();
  changes.keep('take', { gainDb: 6 });
  changes.settle('take');

  endFirstReading();
  expect(changes.of('take')).toEqual({ octave: 1, gainDb: 6 });

  changes.startReading()();
  expect(changes.of('take')).toEqual({});
});
