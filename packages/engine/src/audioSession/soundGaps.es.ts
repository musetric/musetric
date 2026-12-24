import { median, pushWithin } from '../audioOutput/clockReadings.es.js';

const lateWindow = 30;
const waverMs = 8;

export type SoundGaps = {
  readGapMs: (startMs: number, durationMs: number) => number;
};

export const createSoundGaps = (): SoundGaps => {
  const latenesses: number[] = [];
  let soundMs = 0;

  return {
    readGapMs: (startMs, durationMs) => {
      const lateMs = startMs - soundMs;
      const isGap =
        latenesses.length > 0 && lateMs - Math.max(...latenesses) > waverMs;
      const gapMs = isGap ? lateMs - median(latenesses) : 0;
      pushWithin(latenesses, lateMs - gapMs, lateWindow);
      soundMs += gapMs + durationMs;
      return gapMs;
    },
  };
};
