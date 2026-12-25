import { describe, expect, it } from 'vitest';
import { getSungLevels } from '../drawPiece.js';

describe('the voice in the picture of a piece', () => {
  it('stands at its place in the song', () => {
    const run = { songSeconds: 2, tempo: 1, lufs: [-20, -30], topDb: [-9, -9] };
    const { blockSeconds, levels, broken } = getSungLevels([run], 0);
    expect(blockSeconds).toBeCloseTo(0.1);
    expect(levels.slice(20)).toEqual([-20, -30]);
    expect(levels.slice(0, 20).every((level) => level === undefined)).toBe(
      true,
    );
    expect(broken).toEqual([]);
  });

  it('is loudest where a faster song brings two blocks together', () => {
    const run = {
      songSeconds: 0,
      tempo: 0.5,
      lufs: [-20, -30, -40, -25],
      topDb: [-9, -9, -9, -9],
    };
    expect(getSungLevels([run], 0).levels).toEqual([-20, -25]);
  });

  it('breaks where the microphone itself is full, whatever the gain', () => {
    const run = { songSeconds: 0, tempo: 1, lufs: [-9, -9], topDb: [6, 12] };
    expect(getSungLevels([run], 12).broken).toEqual([1]);
    expect(getSungLevels([run], 0).broken).toEqual([0, 1]);
  });
});
