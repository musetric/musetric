import { describe, expect, it } from 'vitest';
import { createTimedMicrophoneRuntime } from '../timedMicrophoneRuntime.worklet.js';
import { loadTestCapture } from './captureModule.js';

const rate = 48000;
const blockSize = 128;
const chunkSize = 1920;
const fadeFrames = 256;
const delay = 0.45 * rate;
const captureStart = 4800;
const deliveryFrames = 0.08 * rate;

const spread = (index: number) => ((index * 3) % 5) / 2 - 1;

type Simulation = {
  seconds: number;
  sourceRate?: number;
  clockRatio?: number;
  jitterFrames?: number;
  shift?: { from: number; frames: number };
  lateChunk?: number;
  onReady?: () => void;
};

type Played = {
  frame: number;
  value: number;
  expected: number;
};

const simulate = (simulation: Simulation) => {
  const sourceRate = simulation.sourceRate ?? rate;
  const capturedRate = sourceRate * (simulation.clockRatio ?? 1);
  const jitterFrames = simulation.jitterFrames ?? 0;
  const { shift } = simulation;
  const runtime = createTimedMicrophoneRuntime(
    loadTestCapture(),
    rate,
    simulation.onReady ?? (() => undefined),
  );
  const shiftAt = (frame: number) =>
    shift && frame >= shift.from ? shift.frames : 0;
  const captureFrame = (sourceFrame: number) => {
    const frame = captureStart + (sourceFrame * rate) / capturedRate;
    return frame + shiftAt(frame);
  };
  const chunks = Array.from(
    { length: Math.ceil((simulation.seconds * capturedRate) / chunkSize) },
    (_, index) => {
      const frame = index * chunkSize;
      const late = index === simulation.lateChunk ? delay : 0;
      return {
        frame,
        at: captureFrame(frame) + delay + jitterFrames * spread(index),
        deliveredAt: captureFrame(frame + chunkSize) + deliveryFrames + late,
      };
    },
  );
  const played: Played[] = [];
  const blocks = Math.round((simulation.seconds * rate) / blockSize);
  let next = 0;
  const pending = chunks.toSorted(
    (left, right) => left.deliveredAt - right.deliveredAt,
  );
  for (let block = 0; block < blocks; block += 1) {
    const currentFrame = block * blockSize;
    while (next < pending.length && pending[next].deliveredAt <= currentFrame) {
      const chunk = pending[next];
      runtime.push({
        frame: chunk.frame,
        at: chunk.at,
        sampleRate: sourceRate,
        samples: Float32Array.from(
          { length: chunkSize },
          (_, index) => chunk.frame + index,
        ),
      });
      next += 1;
    }
    const output = new Float32Array(blockSize);
    runtime.process(output, currentFrame);
    const frame = currentFrame + blockSize - 1;
    const captured = frame - delay;
    played.push({
      frame,
      value: output[blockSize - 1],
      expected:
        ((captured - captureStart - shiftAt(captured)) * capturedRate) / rate,
    });
  }
  return played;
};

const largestError = (played: Played[], fromSeconds: number) =>
  Math.max(
    ...played
      .filter((sample) => sample.frame >= fromSeconds * rate)
      .map((sample) => Math.abs(sample.value - sample.expected)),
  );

const meanError = (played: Played[], fromSeconds: number) => {
  const errors = played
    .filter((sample) => sample.frame >= fromSeconds * rate)
    .map((sample) => sample.value - sample.expected);
  return errors.reduce((sum, error) => sum + error, 0) / errors.length;
};

type Stretch = {
  sampleRate: number;
  from: number;
  until: number;
  firstStampError?: number;
};

const captureStretches = (stretches: Stretch[]) => {
  let frame = 0;
  let end = 0;
  return stretches.flatMap((stretch) => {
    const { sampleRate, from, until, firstStampError = 0 } = stretch;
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
          stampedAt: capturedAt + (index === 0 ? firstStampError : 0),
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
      const { frame, sampleRate, stampedAt, samples } = chunks[next];
      const at = stampedAt + delay - (now < halt.until ? 0 : halted);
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
  it('plays a sample at the frame given for its capture time', () => {
    const played = simulate({ seconds: 3 });
    expect(largestError(played, 1)).toBeLessThan(0.01);
  });

  it('stays within a millisecond of jittered capture times', () => {
    const played = simulate({ seconds: 6, jitterFrames: rate / 1000 });
    expect(largestError(played, 1)).toBeLessThan(rate / 1000);
    expect(Math.abs(meanError(played, 1))).toBeLessThan(rate / 10000);
  });

  it('converts a microphone at another sample rate', () => {
    const played = simulate({ seconds: 6, sourceRate: 44100 });
    expect(largestError(played, 1)).toBeLessThan(0.05);
  });

  it.each([
    [48000, 16000, 0],
    [48000, 44100, 0],
    [44100, 48000, 0],
    [48000, 96000, 0],
    [48000, 44100, -0.1 * rate],
  ])(
    'keeps every sample in its place when %i Hz becomes %i Hz with a first stamp %i frames off',
    (first, second, firstStampError) => {
      const pauseFrom = 2 * rate;
      const pauseUntil = 2.1 * rate;
      const output = playStretches([
        { sampleRate: first, from: 0, until: pauseFrom },
        {
          sampleRate: second,
          from: pauseUntil,
          until: 4 * rate,
          firstStampError,
        },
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

  it('follows a microphone clock that drifts from the output clock', () => {
    const played = simulate({ seconds: 20, clockRatio: 1.0001 });
    expect(largestError(played, 2)).toBeLessThan(rate / 1000);
  });

  it('jumps to an output clock re-estimated by 10 ms', () => {
    const played = simulate({
      seconds: 4,
      shift: { from: 2 * rate, frames: 0.01 * rate },
    });
    expect(largestError(played, 2.5)).toBeLessThan(0.05);
  });

  it('fades a late chunk to silence and back and keeps the next ones on time', () => {
    const lateChunk = 40;
    const played = simulate({ seconds: 4, lateChunk });
    const lateFrom = captureStart + lateChunk * chunkSize + delay;
    const lateTo = lateFrom + chunkSize;
    const between = (from: number, to: number) =>
      played.filter((sample) => sample.frame >= from && sample.frame < to);
    const silent = between(lateFrom + fadeFrames, lateTo - fadeFrames);
    expect(silent.map((sample) => sample.value)).toEqual(silent.map(() => 0));
    const fading = [
      ...between(lateFrom, lateFrom + fadeFrames),
      ...between(lateTo - fadeFrames, lateTo),
    ];
    expect(fading).toHaveLength((2 * fadeFrames) / blockSize);
    for (const sample of fading) {
      expect(sample.value).toBeGreaterThan(0);
      expect(sample.value).toBeLessThan(sample.expected);
    }
    const after = played.filter(
      (sample) => sample.frame >= lateFrom + chunkSize + blockSize,
    );
    expect(largestError(after, 0)).toBeLessThan(0.01);
  });

  it('fades out where the microphone pauses for longer than the delay', () => {
    const runtime = createTimedMicrophoneRuntime(
      loadTestCapture(),
      rate,
      () => undefined,
    );
    const pauseFrom = 50 * chunkSize;
    const pauseUntil = 63 * chunkSize;
    const frames = Array.from(
      { length: Math.round((3 * rate) / chunkSize) },
      (_, index) => index * chunkSize,
    ).filter((frame) => frame < pauseFrom || frame >= pauseUntil);
    const output = new Float32Array(3 * rate);
    let next = 0;
    for (let now = 0; now < output.length; now += blockSize) {
      while (
        next < frames.length &&
        captureStart + frames[next] + chunkSize + deliveryFrames <= now
      ) {
        const frame = frames[next];
        runtime.push({
          frame,
          at: captureStart + frame + delay,
          sampleRate: rate,
          samples: Float32Array.from(
            { length: chunkSize },
            (_, index) => frame + index,
          ),
        });
        next += 1;
      }
      runtime.process(output.subarray(now, now + blockSize), now);
    }
    const heard = (frame: number) => captureStart + frame + delay;
    const steps = output
      .subarray(rate)
      .map((value, index) => Math.abs(value - output[rate + index - 1]));
    expect(Math.max(...steps)).toBeLessThan((2 * pauseUntil) / fadeFrames);
    expect(
      output
        .subarray(heard(pauseFrom) + fadeFrames, heard(pauseUntil) - fadeFrames)
        .every((value) => value === 0),
    ).toBe(true);
  });

  it('reports ready once the first captured sample plays', () => {
    let readyCount = 0;
    simulate({
      seconds: 1,
      onReady: () => {
        readyCount += 1;
      },
    });
    expect(readyCount).toBe(1);
  });
});
