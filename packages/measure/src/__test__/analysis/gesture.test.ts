import { expect, it } from 'vitest';
import { getMean } from '../dsp/stats.js';
import { type GestureRun } from '../gestureRun.js';
import { analyzeGesture, glideStartMs } from './gesture.js';
import { glidesAsUnpressed } from './gestureChecks.js';

const releasedAt = 1000;
const glideFrames = 48_000;
const slowingMs = 280;
const frameMs = 16;

const getGlided = (ms: number) => 1 - Math.exp(-ms / slowingMs);

const createFlick = (firstFrameAfterMs: number, lateMs: number): GestureRun => {
  const view = { minFrequency: 0, maxFrequency: 0 };
  const frames = Array.from({ length: 80 }, (_, index) => {
    const since = firstFrameAfterMs + (index - 4) * frameMs;
    return {
      at: releasedAt + since + (index === 10 ? lateMs : 0),
      frameIndex: glideFrames * (since < 0 ? since / 200 : getGlided(since)),
      playing: false,
      held: index < 75,
    };
  });
  return {
    sampleRate: 48_000,
    frameCount: 480_000,
    place: { width: 100, height: 100 },
    pictureWidth: 100,
    inputs: [
      { at: releasedAt - 60, type: 'pointerdown', x: 0, y: 0 },
      { at: releasedAt, type: 'pointerup', x: 0, y: 0 },
    ],
    seeks: [
      { at: releasedAt - 1, frameIndex: 0, origin: 'spectrogram' },
      { at: releasedAt + 5, frameIndex: 900, origin: 'spectrogram' },
    ],
    sounds: [],
    frames,
    before: view,
    after: view,
  };
};

const getUnpressedPath = (ms: number) => {
  const start = Array.from({ length: glideStartMs / 10 }, (_, index) =>
    getGlided((index + 1) * 10),
  );
  return getGlided(ms) / getMean(start);
};

it.each([
  [1, 0],
  [8, 0],
  [15, 0],
  [8, 5],
])(
  'reads the same glide with its first frame %i ms after the release and one %i ms late',
  (firstFrameAfterMs, lateMs) => {
    const { glide } = analyzeGesture(createFlick(firstFrameAfterMs, lateMs));
    const path = glide?.path[4] ?? 0;
    expect(Math.abs(path / getUnpressedPath(500) - 1)).toBeLessThan(0.01);
  },
);

it.each([
  ['passes a glide with one late frame', [0, 0, 0.2, 0, 0], undefined],
  [
    'fails a glide that goes on beside its way',
    [0, 0, 0.2, 0.2, 0.2],
    '300 ms after the release the view was',
  ],
])('%s', (_name, off, expected) => {
  const result = analyzeGesture(createFlick(8, 0));
  const { glide } = result;
  if (!glide) {
    throw new Error('The flick did not glide');
  }
  const path = glide.path.map((moved, index) => moved + (off.at(index) ?? 0));
  const difference = glidesAsUnpressed(
    { ...result, glide: { ...glide, path } },
    { framesPerPixel: 1, glide },
  );
  expect(difference?.slice(0, expected?.length)).toBe(expected);
});
