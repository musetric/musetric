import { describe, expect, it } from 'vitest';
import {
  getLastSecondShare,
  getRunUpFigure,
  getRunUpShare,
  getRunUpStart,
} from '../runUp.js';

describe('the run-up before a piece', () => {
  it.each([0.2, 0.5, 1, 1.5])(
    'lasts 3 s as it is heard and counts its seconds, at a tempo of %f',
    (tempoRatio) => {
      const from = getRunUpStart(20.1, tempoRatio);
      const runUp = { from, to: 20.1 };
      expect((runUp.to - from) / tempoRatio).toBeCloseTo(3);
      const figures = [0.01, 0.99, 1.01, 1.99, 2.01, 2.99].map((heard) =>
        getRunUpFigure(runUp, from + heard * tempoRatio),
      );
      expect(figures).toEqual([3, 3, 2, 2, 1, 1]);
    },
  );

  it('shows no figure until the song runs', () => {
    expect(getRunUpFigure({ from: 7, to: 10 }, 7)).toBeUndefined();
  });

  it('begins before a song whose piece stands at its start', () => {
    expect(getRunUpStart(0.5, 1)).toBeCloseTo(-2.5);
  });

  it('closes at the end', () => {
    const runUp = { from: 7, to: 10 };
    expect(getRunUpShare(runUp, 7)).toBe(0);
    expect(getRunUpShare(runUp, 8.5)).toBeCloseTo(0.5);
    expect(getRunUpShare(runUp, 10)).toBe(1);
    expect(getRunUpFigure(runUp, 10)).toBe(1);
  });

  it('knows how much of the last second has passed', () => {
    const runUp = { from: 7, to: 10 };
    expect(getLastSecondShare(runUp, 8.9)).toBe(0);
    expect(getLastSecondShare(runUp, 9.5)).toBeCloseTo(0.5);
    expect(getLastSecondShare(runUp, 10)).toBe(1);
  });
});
