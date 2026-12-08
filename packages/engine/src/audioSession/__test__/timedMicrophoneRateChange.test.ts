import { describe, expect, it } from 'vitest';
import { createTimedMicrophoneRuntime } from '../timedMicrophoneRuntime.worklet.js';
import { loadTestCapture } from './captureModule.js';
import {
  blockSize,
  delay,
  deliveryFrames,
  fadeFrames,
  rate,
} from './timedMicrophone.fixtures.js';

type Stretch = {
  sampleRate: number;
  from: number;
  until: number;
};

const captureStretches = (stretches: Stretch[]) => {
  let frame = 0;
  let end = 0;
  return stretches.flatMap((stretch) => {
    const { sampleRate, from, until } = stretch;
    const length = sampleRate / 50;
    const ratio = rate / sampleRate;
    frame += Math.round((from - end) / ratio);
    end = until;
    return Array.from(
      { length: Math.round((until - from) / (length * ratio)) },
      (_, index) => {
        const capturedAt = from + index * length * ratio;
        const chunk = {
          frame,
          sampleRate,
          capturedAt,
          deliveredAt: capturedAt + length * ratio + deliveryFrames,
          samples: Float32Array.from(
            { length },
            (__, sample) => capturedAt + sample * ratio,
          ),
        };
        frame += length;
        return chunk;
      },
    );
  });
};

type Halt = {
  from: number;
  until: number;
};

const neverHalted: Halt = { from: 0, until: 0 };

const playStretches = (stretches: Stretch[], halt = neverHalted) => {
  const runtime = createTimedMicrophoneRuntime(
    loadTestCapture(),
    rate,
    () => undefined,
  );
  const chunks = captureStretches(stretches);
  const halted = halt.until - halt.from;
  const output = new Float32Array(stretches[stretches.length - 1].until);
  let next = 0;
  let played = 0;
  for (let now = 0; now < output.length; now += blockSize) {
    while (next < chunks.length && chunks[next].deliveredAt <= now) {
      const { frame, sampleRate, capturedAt, samples } = chunks[next];
      const at = capturedAt + delay - (now < halt.until ? 0 : halted);
      runtime.push({ frame, at, sampleRate, samples });
      next += 1;
    }
    if (now < halt.from || now >= halt.until) {
      runtime.process(output.subarray(played, played + blockSize), played);
      played += blockSize;
    }
  }
  return output.subarray(0, played);
};

const edgeOf = (sampleRate: number) =>
  blockSize + Math.ceil(((32 + fadeFrames) * rate) / sampleRate);

const largestStep = (output: Float32Array, from: number) =>
  output
    .subarray(from)
    .reduce(
      (largest, value, index, values) =>
        index === 0
          ? largest
          : Math.max(largest, Math.abs(value - values[index - 1])),
      0,
    );

const largestMiss = (
  output: Float32Array,
  from: number,
  until: number,
  expected: (frame: number) => number,
) =>
  output
    .subarray(from, until)
    .reduce(
      (largest, value, index) =>
        Math.max(largest, Math.abs(value - expected(from + index))),
      0,
    );

describe('timed microphone runtime', () => {
  it.each([
    [48000, 16000],
    [48000, 44100],
    [44100, 48000],
    [48000, 96000],
  ])(
    'keeps every sample in its place when %i Hz becomes %i Hz',
    (first, second) => {
      const pauseFrom = 2 * rate;
      const pauseUntil = 2.1 * rate;
      const output = playStretches([
        { sampleRate: first, from: 0, until: pauseFrom },
        { sampleRate: second, from: pauseUntil, until: 4 * rate },
      ]);
      const edge = edgeOf(Math.min(first, second));
      const capturedAt = (frame: number) => frame - delay;
      const misses = [
        largestMiss(output, rate, pauseFrom + delay - edge, capturedAt),
        largestMiss(
          output,
          pauseFrom + delay + edge,
          pauseUntil + delay - edge,
          () => 0,
        ),
        largestMiss(
          output,
          pauseUntil + delay + edge,
          output.length,
          capturedAt,
        ),
      ];
      expect(Math.max(...misses)).toBeLessThan(0.1);
    },
  );

  it.each([
    [48000, 44100],
    [44100, 48000],
    [48000, 16000],
  ])(
    'fades into the pause and out of it when %i Hz becomes %i Hz',
    (first, second) => {
      const pauseFrom = 2 * rate;
      const pauseUntil = 2.1 * rate;
      const output = playStretches([
        { sampleRate: first, from: 0, until: pauseFrom },
        { sampleRate: second, from: pauseUntil, until: 3 * rate },
      ]);
      expect(largestStep(output, rate)).toBeLessThan(
        (2 * pauseUntil) / fadeFrames,
      );
    },
  );

  it('plays all that is captured after a halt of the output in which 48000 Hz became 16000 Hz and 48000 Hz again', () => {
    const halt = { from: 2 * rate, until: 5 * rate };
    const output = playStretches(
      [
        { sampleRate: 48000, from: 0, until: 2.5 * rate },
        { sampleRate: 16000, from: 2.6 * rate, until: 3.5 * rate },
        { sampleRate: 48000, from: 3.6 * rate, until: 8 * rate },
      ],
      halt,
    );
    const halted = halt.until - halt.from;
    expect(
      largestMiss(
        output,
        halt.from + delay + edgeOf(16000),
        output.length,
        (frame) => frame - delay + halted,
      ),
    ).toBeLessThan(0.1);
  });
});
