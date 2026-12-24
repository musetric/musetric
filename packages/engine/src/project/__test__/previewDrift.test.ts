import { createHeldPlayheadValue } from '@musetric/transport';
import { describe, expect, it } from 'vitest';
import {
  createLivePreview,
  type LivePreviewTake,
} from '../livePreview.worker.js';
import {
  alignFrames,
  lagOf,
  mostLagFrames,
} from '../previewAlignment.worker.js';

const sampleRate = 48_000;
const framesPerMs = sampleRate / 1000;
const placedFrames = 256;
const takenAfterFrames = 7_200;
const farthestFrames = 10 * framesPerMs;
const partials = [1, 0.6, 0.45, 0.3, 0.2];
const vibratoFrequency = 5.5;
const pitches = [98, 220, 392];

type Voice = (frame: number) => number;

const createNote =
  (pitch: number, vibrato = 0): Voice =>
  (frame) => {
    const time = frame / sampleRate;
    const turns =
      pitch *
      (time +
        (vibrato * Math.sin(2 * Math.PI * vibratoFrequency * time)) /
          (2 * Math.PI * vibratoFrequency));
    return partials.reduce(
      (sum, level, partial) =>
        sum + 0.1 * level * Math.sin(2 * Math.PI * (partial + 1) * turns),
      0,
    );
  };

const createSungNote = (pitch: number) => createNote(pitch, 0.03);

const glide: Voice = (frame) => {
  const time = frame / sampleRate;
  return Math.sin(2 * Math.PI * (150 * time + 1_500 * time * time));
};

const createNoise = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 16_807) % 2_147_483_647;
    return state / 2_147_483_647 - 0.5;
  };
};

const drawVoice = (voice: Voice, from: number, frameCount: number, step = 1) =>
  Float32Array.from({ length: frameCount }, (_, index) =>
    voice((from + index) * step),
  );

const addNoise = (samples: Float32Array, level: number, noise: () => number) =>
  samples.map((sample) => sample + level * noise());

type Sung = {
  seconds: number;
  voice: Voice;
  chunkFrames: number;
  late?: number;
  clockStep?: number;
  isLost?: (chunk: number) => boolean;
  jitterMsAt?: (chunk: number) => number;
};

const sing = (options: Sung) => {
  const { seconds, voice, chunkFrames, late = 0, clockStep = 1 } = options;
  const { isLost = () => false, jitterMsAt = () => 0 } = options;
  const frameCount = seconds * sampleRate;
  const take: LivePreviewTake = {
    key: 'live',
    startFrame: 0,
    tempo: 1,
    frameCount: 2 * frameCount,
  };
  const distances: number[] = [];
  const drawnEnds: number[] = [];
  let taken = 0;
  const preview = createLivePreview({
    convert: (chunk) => chunk,
    playhead: {
      read: () => ({ ...createHeldPlayheadValue(0, 1), rate: 1 }),
      readFrameIndexAt: (at) => at * framesPerMs + late,
    },
    write: (offset, samples) => {
      drawnEnds.push(offset + samples.length);
    },
  });
  preview.show(take);
  for (let frame = 0; frame < frameCount; frame += chunkFrames) {
    const chunk = frame / chunkFrames;
    const heardAt = frame * clockStep;
    if (!isLost(chunk)) {
      drawnEnds.length = 0;
      preview.capture({
        capturedAt: heardAt / framesPerMs + jitterMsAt(chunk),
        sampleRate,
        samples: drawVoice(voice, frame, chunkFrames),
      });
      if (taken > 0) {
        distances.push(
          drawnEnds.length > 0
            ? drawnEnds[drawnEnds.length - 1] - chunkFrames - heardAt
            : -takenAfterFrames,
        );
      }
    }
    while (taken + placedFrames <= heardAt - takenAfterFrames) {
      preview.place(
        taken,
        drawVoice(voice, taken, placedFrames, 1 / clockStep),
      );
      taken += placedFrames;
    }
  }
  return distances;
};

const farthest = (distances: readonly number[]) =>
  distances.reduce((most, each) => Math.max(most, Math.abs(each)), 0);

describe('where the preview of a take lies', () => {
  it.each(pitches)(
    'holds a note of %i Hz in its place for 10 s over holes of 5 ms',
    (pitch) => {
      const distances = sing({
        seconds: 10,
        voice: createSungNote(pitch),
        chunkFrames: 5 * framesPerMs,
        isLost: (chunk) => chunk % 10 === 9,
      });

      expect(farthest(distances)).toBeLessThan(farthestFrames);
    },
  );

  it.each(pitches)(
    'holds an even note of %i Hz in its place over a hole of 10 ms now and then',
    (pitch) => {
      const distances = sing({
        seconds: 4,
        voice: createNote(pitch),
        chunkFrames: 10 * framesPerMs,
        isLost: (chunk) => chunk % 45 === 44,
      });

      expect(farthest(distances)).toBeLessThan(farthestFrames);
    },
  );

  it.each(pitches)(
    'holds a note of %i Hz in its place while the times of the chunks waver',
    (pitch) => {
      const waveringMs = [-4, -1.3, 1.4, 3.8];
      const distances = sing({
        seconds: 4,
        voice: createSungNote(pitch),
        chunkFrames: 10 * framesPerMs,
        late: 160,
        jitterMsAt: (chunk) => waveringMs[Math.floor(chunk / 4) % 4],
      });

      expect(farthest(distances)).toBeLessThan(farthestFrames);
    },
  );

  it.each([0.998, 1.002])(
    'follows a microphone whose clock runs %f of the song',
    (clockStep) => {
      const distances = sing({
        seconds: 10,
        voice: createSungNote(98),
        chunkFrames: 10 * framesPerMs,
        clockStep,
      });

      expect(farthest(distances)).toBeLessThan(farthestFrames);
    },
  );

  it('never runs away from the clock, however the times of the chunks scatter', () => {
    const scatter = createNoise(11);
    const distances = sing({
      seconds: 4,
      voice: createNote(98),
      chunkFrames: 10 * framesPerMs,
      jitterMsAt: () => 14 * scatter(),
    });

    expect(farthest(distances)).toBeLessThan(3 * mostLagFrames);
  });

  it.each([1_024, 700, 160, 0, -85, -700, -1_024])(
    'brings a preview back that lies %i frames beside the take',
    (late) => {
      const distances = sing({
        seconds: 1,
        voice: glide,
        chunkFrames: 128,
        late,
      });

      expect(farthest(distances.slice(-100))).toBe(0);
    },
  );
});

describe('the lag of a preview behind its take', () => {
  const spanFrames = alignFrames + 2 * mostLagFrames;
  const start = 48_000;
  const onClock = () => ({ previewEnd: 0, clockEnd: 0, searchedAt: undefined });

  it('is none where a place periods aside is barely more alike', () => {
    const voice = createNote(240);
    const clean = drawVoice(voice, start, alignFrames);
    const cleanUnder = drawVoice(voice, start - mostLagFrames, spanFrames);
    const lags = Array.from({ length: 20 }, (_, index) => {
      const noise = createNoise(index + 1);
      const own = addNoise(clean, 0.09, noise);
      const under = addNoise(cleanUnder, 0.09, noise);
      return lagOf(own, under, start, onClock());
    });

    expect(lags).toEqual(lags.map(() => 0));
  });

  it('is none where too little of the preview is drawn to tell', () => {
    const own = drawVoice(createNote(220), start, alignFrames);
    const under = drawVoice(
      createNote(220),
      start - mostLagFrames - 100,
      spanFrames,
    );
    for (let hole = 0; hole < spanFrames; hole += alignFrames) {
      under.fill(Number.NaN, hole, hole + 0.75 * alignFrames);
    }

    expect(lagOf(own, under, start, onClock())).toBe(0);
  });

  it.each([1_024, 300, -300, -1_024])(
    'is %i frames where only that place is alike, holes or not',
    (late) => {
      const own = drawVoice(glide, start, alignFrames);
      const under = drawVoice(glide, start - mostLagFrames - late, spanFrames);
      expect(lagOf(own, under, start, onClock())).toBe(late);

      for (let hole = 200; hole < spanFrames; hole += 1_000) {
        under.fill(Number.NaN, hole, hole + 5 * framesPerMs);
      }
      expect(lagOf(own, under, start, onClock())).toBe(late);
    },
  );
});
