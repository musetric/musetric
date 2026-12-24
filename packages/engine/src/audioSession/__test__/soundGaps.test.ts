import { describe, expect, it } from 'vitest';
import { createSoundGaps } from '../soundGaps.es.js';

const chunkMs = 10;
const waverMs = [0, 5, -4, 5, -3, 4.6, -4, 2];
const waverSpreadMs = 9;

const readGaps = (lostBefore: Record<number, number>, count = 200) => {
  const gaps = createSoundGaps();
  const found: Record<number, number> = {};
  let soundMs = 90_000;
  for (let index = 0; index < count; index += 1) {
    soundMs += (lostBefore[index] ?? 0) + chunkMs;
    const startMs = soundMs + waverMs[index % waverMs.length];
    const gapMs = gaps.readGapMs(startMs, chunkMs);
    if (gapMs !== 0) {
      found[index] = gapMs;
    }
  }
  return found;
};

describe('gaps in the sound of the microphone', () => {
  it('are not seen in times that only waver', () => {
    expect(readGaps({})).toEqual({});
  });

  it('are found where chunks are lost, though the times waver', () => {
    const lostBefore = { 50: 20, 90: 400, 130: 1000 };
    const found = readGaps(lostBefore);
    expect(Object.keys(found)).toEqual(Object.keys(lostBefore));
    for (const [index, lostMs] of Object.entries(lostBefore)) {
      expect(Math.abs(found[Number(index)] - lostMs)).toBeLessThanOrEqual(
        waverSpreadMs,
      );
    }
  });

  it('are found at the second chunk', () => {
    expect(readGaps({ 1: 100 }, 3)).toEqual({ 1: 105 });
  });
});
