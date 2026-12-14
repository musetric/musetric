import { isWithinSpread, median, pushWithin } from './clockReadings.es.js';
import { type Heard } from './outputClockBasis.js';
import { readClockOffset } from './outputTimestamp.js';

export const sampleWindow = 15;
export const refillCount = 6;
export const timestampMoveSeconds = 0.005;

export type HeardOffsets = {
  push: (heard: Heard) => boolean;
  read: () => number;
  refills: () => boolean;
  setRefills: (refills: boolean) => void;
  clear: () => void;
};

export const createHeardOffsets = (byTimestamp: boolean): HeardOffsets => {
  const offsets: number[] = [];
  let refilling = false;
  let heardMs = 0;
  let settled = false;

  const isSettled = (heard: Heard, offset: number) =>
    heard.reported
      ? offsets.length > 0 &&
        Math.abs(offset - median(offsets)) <= timestampMoveSeconds
      : byTimestamp ||
        offsets.length < refillCount ||
        isWithinSpread(offsets, offset, timestampMoveSeconds);

  return {
    push: (heard) => {
      if (offsets.length === 0 || heard.performanceMs !== heardMs) {
        const offset = readClockOffset(heard);
        settled = isSettled(heard, offset);
        if (!settled && offsets.length > 0) {
          offsets.length = 0;
          refilling = true;
        }
        pushWithin(offsets, offset, sampleWindow);
        heardMs = heard.performanceMs;
        if (offsets.length >= refillCount) {
          refilling = false;
        }
      }
      return settled && !refilling;
    },
    read: () => median(offsets),
    refills: () => refilling,
    setRefills: (refills) => {
      refilling = refills;
    },
    clear: () => {
      offsets.length = 0;
    },
  };
};
