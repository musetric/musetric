import { isWithinSpread, median, pushWithin } from './clockReadings.es.js';
import { type Heard } from './outputClockBasis.js';
import { readClockOffset, readReportedOffsets } from './outputTimestamp.js';

export const sampleWindow = 15;
export const refillCount = 6;
const seenWindow = 60;
const clockStepSeconds = 0.002;
export const timestampMoveSeconds = 0.005;
const startupSampleSpacingMs = 3;
export const startupSampleDelaysMs = Array.from(
  { length: sampleWindow },
  (_, index) => index * startupSampleSpacingMs,
);

export const isToldElsewhere = async (
  readContext: () => AudioContext,
  readOffset: () => number | undefined,
) => {
  const told = await readReportedOffsets(readContext, startupSampleDelaysMs);
  const offset = readOffset();
  return (
    offset !== undefined &&
    told.length >= refillCount &&
    Math.abs(median(told) - offset) > timestampMoveSeconds
  );
};

export type HeardOffsets = {
  push: (heard: Heard) => boolean;
  read: () => number;
  jitter: () => number;
  fallsBehind: (contextOffset: number) => boolean;
  refills: () => boolean;
  setRefills: (refills: boolean) => void;
  clear: () => void;
};

export const createHeardOffsets = (byTimestamp: boolean): HeardOffsets => {
  const offsets: number[] = [];
  const seen: number[] = [];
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

  const clear = () => {
    offsets.length = 0;
    seen.length = 0;
  };

  return {
    push: (heard) => {
      if (offsets.length === 0 || heard.performanceMs !== heardMs) {
        const offset = readClockOffset(heard);
        settled = isSettled(heard, offset);
        if (!settled && offsets.length > 0) {
          clear();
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
    jitter: () =>
      byTimestamp ? 0 : Math.max(...offsets) - Math.min(...offsets),
    fallsBehind: (contextOffset) => {
      if (byTimestamp) {
        return true;
      }
      const least =
        seen.length < sampleWindow
          ? Number.NEGATIVE_INFINITY
          : Math.min(...seen) - clockStepSeconds;
      pushWithin(seen, Math.max(contextOffset, least), seenWindow);
      return offsets.length >= sampleWindow && contextOffset < least;
    },
    refills: () => refilling,
    setRefills: (refills) => {
      refilling = refills;
    },
    clear,
  };
};
