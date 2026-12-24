import { describe, expect, it } from 'vitest';
import { readLeadOffsetDb } from '../lead.js';

const blocks = (level: number, seconds: number) =>
  Array.from({ length: seconds * 10 }, () => level);

describe('how loud the singer is where the user sings', () => {
  const lead = {
    blockSeconds: 0.1,
    lufs: [
      ...blocks(-30, 20),
      ...blocks(-70, 10),
      ...blocks(-20, 20),
      ...blocks(-70, 10),
    ],
  };
  const offsetAt = (fromSeconds: number) =>
    readLeadOffsetDb(lead, { fromSeconds, seconds: 8 });

  it('tells a quiet verse and a loud chorus from the song as a whole', () => {
    expect(offsetAt(5)).toBeLessThan(0);
    expect(offsetAt(32)).toBeGreaterThan(0);
    expect(offsetAt(32) - offsetAt(5)).toBeCloseTo(10, 6);
  });

  it('leaves the pauses of the singer out', () => {
    expect(offsetAt(45)).toBeCloseTo(offsetAt(32), 6);
  });

  it('gates the whole song as the loudness of its stem is gated', () => {
    const syllables = {
      blockSeconds: 0.1,
      lufs: Array.from({ length: 200 }, (_, block) =>
        block % 2 === 0 ? -20 : -60,
      ),
    };
    expect(
      readLeadOffsetDb(syllables, { fromSeconds: 5, seconds: 8 }),
    ).toBeCloseTo(10 * Math.log10(2), 2);
  });

  it('takes the whole song where the singer is silent', () => {
    expect(offsetAt(21)).toBe(0);
    expect(offsetAt(48)).toBe(0);
    expect(
      readLeadOffsetDb(
        { blockSeconds: 0.1, lufs: blocks(-70, 30) },
        { fromSeconds: 5, seconds: 8 },
      ),
    ).toBe(0);
  });
});
