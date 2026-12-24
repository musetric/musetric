import { expect, it } from 'vitest';
import { type GestureRun } from '../gestureRun.js';
import { analyzeGesture } from './gesture.js';
import { glidesAsUnpressed } from './gestureChecks.js';

const releasedAt = 1000;
const glideFrames = 48_000;
const slowingMs = 280;
const frameMs = 16;
const glideMs = 1200;

type Flick = { firstFrameMs: number; stoppedMs?: number };

const getGlided = (ms: number) => 1 - Math.exp(-ms / slowingMs);

const createFlick = (flick: Flick): GestureRun => {
  const { firstFrameMs, stoppedMs = glideMs } = flick;
  const view = { minFrequency: 0, maxFrequency: 0 };
  const frames = Array.from({ length: 90 }, (_, index) => {
    const since = firstFrameMs + (index - 4) * frameMs;
    const glided = getGlided(Math.min(since, stoppedMs));
    return {
      at: releasedAt + since,
      frameIndex: glideFrames * (since < 0 ? since / 200 : glided),
      playing: false,
      held: since < glideMs,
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

const reference = {
  framesPerPixel: 1,
  glide: analyzeGesture(createFlick({ firstFrameMs: 8 })).glide,
};

const compare = (run: GestureRun) =>
  glidesAsUnpressed(analyzeGesture(run), reference);

it.each([1, 15])(
  'reads the same glide with its first frame %i ms after the release',
  (firstFrameMs) => {
    const { glide = [] } = analyzeGesture(createFlick({ firstFrameMs }));
    const { glide: unpressed = [] } = reference;
    expect(glide[0]).toBeCloseTo(unpressed[0], 2);
    expect(glide[4]).toBeCloseTo(unpressed[4], 2);
  },
);

it('passes a glide whose view is late for one frame', () => {
  const run = createFlick({ firstFrameMs: 8 });
  const [shown, , , late] = run.frames.splice(19, 4);
  run.frames.splice(19, 0, shown, { ...late, frameIndex: shown.frameIndex });
  expect(compare(run)).toBeUndefined();
});

it('fails a glide that a press cuts short', () => {
  const run = createFlick({ firstFrameMs: 8, stoppedMs: 300 });
  expect(compare(run)).toMatch(/^100 ms after the release the view was/);
});
