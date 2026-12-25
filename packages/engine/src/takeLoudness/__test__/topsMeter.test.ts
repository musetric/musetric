import { expect, it } from 'vitest';
import { createTopsMeter } from '../topsMeter.worker.js';

const sampleRate = 1000;

const hear = (samples: Float32Array) => {
  const meter = createTopsMeter(sampleRate);
  for (let from = 0; from < samples.length; from += 7) {
    meter.hear(samples.subarray(from, from + 7));
  }
  return meter.tops();
};

const toneAs = (levels: readonly number[], limit: number) =>
  Float32Array.from({ length: levels.length * 100 }, (_, frame) => {
    const level = levels[Math.floor(frame / 100)];
    const sample = level * Math.sin((2 * Math.PI * 20 * frame) / sampleRate);
    return Math.max(-limit, Math.min(limit, sample));
  });

it('gives each block the level its tops hold', () => {
  const [quiet, cut, silent] = hear(toneAs([0.1, 2, 0], 0.5));
  expect(quiet).toBeCloseTo(-20, 0);
  expect(cut).toBeCloseTo(-6.02, 1);
  expect(silent).toBe(-120);
});

it('leaves out a click and a block that is not whole', () => {
  const samples = toneAs([0.1], 1);
  samples.set([1, -1], 50);
  expect(hear(samples)[0]).toBeLessThan(-19);
  expect(hear(samples.subarray(0, 99))).toEqual([]);
});
