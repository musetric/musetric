import { describe, expect, it } from 'vitest';
import { findClicks } from './clicks.js';

const rate = 48_000;

describe('the timing click detector', () => {
  it('does not turn digital silence into clicks', () => {
    expect(findClicks(new Float32Array(rate), rate)).toEqual([]);
    expect(findClicks(Float32Array.of(1), rate)).toEqual([]);
  });

  it.each([
    0,
    -1,
    1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ])('rejects an unusable sample rate', (invalid) => {
    expect(() => findClicks(new Float32Array(rate), invalid)).toThrow(
      'sample rate',
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    'rejects non-finite samples, including a signal shorter than the window',
    (invalid) => {
      const short = Float32Array.of(invalid);
      const long = new Float32Array(rate);
      long[rate / 2] = invalid;
      expect(() => findClicks(short, rate)).toThrow('non-finite samples');
      expect(() => findClicks(long, rate)).toThrow('non-finite samples');
    },
  );

  it('rejects non-finite input even when another part contains a click', () => {
    const signal = new Float32Array(rate);
    for (let frame = 0; frame < rate * 0.05; frame += 1) {
      signal[12_000 + frame] =
        Math.sin((2 * Math.PI * 880 * frame) / rate) *
        Math.exp(-frame / (rate * 0.015));
    }
    signal[36_000] = Number.NaN;
    expect(() => findClicks(signal, rate)).toThrow('non-finite samples');
  });

  it('rejects overflow in the score of finite input', () => {
    expect(() =>
      findClicks(new Float64Array(rate).fill(Number.MAX_VALUE), rate),
    ).toThrow('score is not finite');
  });

  it('still finds a generated computational click', () => {
    const signal = new Float32Array(rate);
    for (let frame = 0; frame < rate * 0.05; frame += 1) {
      signal[12_000 + frame] =
        Math.sin((2 * Math.PI * 880 * frame) / rate) *
        Math.exp(-frame / (rate * 0.015));
    }
    const found = findClicks(signal, rate);
    expect(found).toHaveLength(1);
    expect(Math.abs(found[0] - 12_000)).toBeLessThan(48);
  });
});
