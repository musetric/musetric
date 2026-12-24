import { expect, it } from 'vitest';
import { type GestureRun } from '../gestureRun.js';
import { analyzeGesture } from './gesture.js';

const releasedAt = 1000;
const glideFrames = 48_000;
const slowingMs = 280;
const frameMs = 16;

const getGlided = (ms: number) => 1 - Math.exp(-ms / slowingMs);

const createFlick = (firstFrameAfterMs: number): GestureRun => {
  const view = { minFrequency: 0, maxFrequency: 0 };
  const frames = Array.from({ length: 80 }, (_, index) => {
    const since = firstFrameAfterMs + (index - 4) * frameMs;
    return {
      at: releasedAt + since,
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

it.each([1, 8, 15])(
  'reads the same glide when its first frame comes %i ms after the release',
  (firstFrameAfterMs) => {
    const { glide } = analyzeGesture(createFlick(firstFrameAfterMs));
    expect(glide?.path[4]).toBeCloseTo(getGlided(500) / getGlided(100), 2);
  },
);
