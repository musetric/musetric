import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initSync } from '@musetric/dsp/stretch';
import { expect, it } from 'vitest';
import { createPageWindow } from '../pageWindow.worker.js';
import { changePiece } from '../takeChange.cross.js';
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
  movedFrames: 0,
  frameCount: rate,
  pageStarts: [0],
  read: async () => Promise.reject(new Error('No page is read here')),
};

it('keeps the pages of a take that is changed and moved', () => {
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

  const change = { octave: -1, gainDb: 6, movedFrames: -480 };
  takes.set([changePiece(source, change)]);

  expect(takes.waiting()).toEqual([]);
  expect(takes.layouts()).toEqual([
    {
      ...before,
      octave: -1,
      gainDb: 6,
      correctionDb: -6,
      songStartFrame: -480,
      movedFrames: -480,
    },
  ]);
});
