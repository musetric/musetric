import { describe, expect, it } from 'vitest';
import { getRunUp, getRunUpFigure, getRunUpShare } from '../runUp.js';

const beatsAt = (tempo: number, from: number, to: number) => {
  const step = 60 / tempo;
  const count = Math.floor((to - from) / step) + 1;
  return Array.from({ length: count }, (_, index) => from + index * step);
};

describe('the run-up before singing', () => {
  it.each([50, 72, 100, 120, 160, 200])(
    'takes the fewest whole beats that last at least 3 s, at %i beats a minute',
    (tempo) => {
      const singAt = 20.1;
      const { beats } = getRunUp({
        beats: beatsAt(tempo, 0, 40),
        singAt,
        startBefore: singAt,
        tempoRatio: 1,
      });
      expect(singAt - beats[0]).toBeGreaterThanOrEqual(3);
      expect(singAt - beats[1]).toBeLessThan(3);
    },
  );

  it.each([0.2, 0.5, 1.5])(
    'lasts at least 3 s as it is heard, at a tempo of %f',
    (tempoRatio) => {
      const { beats } = getRunUp({
        beats: beatsAt(120, 0, 40),
        singAt: 20.4,
        startBefore: 19.5,
        tempoRatio,
      });
      expect((20.4 - beats[0]) / tempoRatio).toBeGreaterThanOrEqual(3);
      expect(beats[0]).toBeLessThanOrEqual(19.5);
    },
  );

  it('counts the beats a song has not begun with yet', () => {
    const { beats } = getRunUp({
      beats: beatsAt(120, 0.5, 40),
      singAt: 1.6,
      startBefore: 1.1,
      tempoRatio: 1,
    });
    expect(beats).toEqual([-1.5, -1, -0.5, 0, 0.5, 1]);
  });

  it.each([
    { singAt: 0, expected: [-3.4, -2.4, -1.4, -0.4] },
    { singAt: 0.5, expected: [-3.4, -2.4, -1.4, -0.4] },
    { singAt: 0.6, expected: [-2.4, -1.4, -0.4] },
  ])(
    'keeps the pace and the beats of a song sung from $singAt s on',
    (place) => {
      const { singAt, expected } = place;
      const { beats } = getRunUp({
        beats: beatsAt(60, 0.6, 40),
        singAt,
        startBefore: singAt,
        tempoRatio: 1,
      });
      expect(beats.map((beat) => Math.round(beat * 1000) / 1000)).toEqual(
        expected,
      );
    },
  );

  it('counts at a pace of its own where no beat is known', () => {
    const { beats } = getRunUp({
      beats: [],
      singAt: 10,
      startBefore: 10,
      tempoRatio: 1,
    });
    expect(beats).toHaveLength(5);
    expect(beats[0]).toBeCloseTo(7);
  });

  it('leaves out a beat right before the first word', () => {
    const { beats } = getRunUp({
      beats: beatsAt(60, 0, 20),
      singAt: 10.2,
      startBefore: 10,
      tempoRatio: 1,
    });
    expect(beats).toEqual([7, 8, 9]);
  });

  it('counts down on the beats and closes at the moment to sing', () => {
    const runUp = { beats: [7, 8, 9], singAt: 10.2 };
    const figures = [6.9, 7, 7.9, 8, 9, 10.1].map((time) =>
      getRunUpFigure(runUp, time),
    );
    expect(figures).toEqual([3, 3, 3, 2, 1, 1]);
    expect(getRunUpShare(runUp, 7)).toBe(0);
    expect(getRunUpShare(runUp, 8.6)).toBeCloseTo(0.5);
    expect(getRunUpShare(runUp, 10.2)).toBe(1);
  });
});
