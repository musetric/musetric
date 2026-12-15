import { pushWithin } from './clockReadings.es.js';
import { timestampMoveSeconds } from './heardOffsets.js';
import { type Heard } from './outputClockBasis.js';
import { readClockOffset } from './outputTimestamp.js';
import { type PublishedReading } from './publishedReading.js';

const agreeingCount = 3;
const sampleSpacingMs = 4;
const publishSlackMs = 20;

type Sample = { toldMs: number; renderAhead: number };

export type FirstReading = {
  read: (
    heard: Heard,
    currentTime: number,
    nowMs: number,
  ) => number[] | undefined;
  sampleSoon: (sample: () => void) => void;
  whenRead: () => Promise<void>;
  forget: () => void;
};

export const createFirstReading = (
  published: PublishedReading,
  readWaitMs: () => number,
): FirstReading => {
  const toldMs: number[] = [];
  const offsets: number[] = [];
  let samples: Sample[] = [];
  let soon: ReturnType<typeof setTimeout> | undefined = undefined;
  const waits = () => !published.read() && readWaitMs() > 0;
  const forget = () => {
    toldMs.length = 0;
    offsets.length = 0;
    samples = [];
  };

  return {
    read: (heard, currentTime, nowMs) => {
      const renderAhead =
        currentTime -
        (heard.contextTime + (nowMs - heard.performanceMs) / 1000);
      if (!waits()) {
        return [renderAhead];
      }
      if (!heard.reported) {
        return undefined;
      }
      if (heard.performanceMs !== toldMs.at(-1)) {
        pushWithin(toldMs, heard.performanceMs, agreeingCount);
        pushWithin(offsets, readClockOffset(heard), agreeingCount);
        samples = samples.filter((sample) => sample.toldMs >= toldMs[0]);
      }
      samples.push({ toldMs: heard.performanceMs, renderAhead });
      if (
        offsets.length < agreeingCount ||
        Math.max(...offsets) - Math.min(...offsets) > timestampMoveSeconds
      ) {
        return undefined;
      }
      const agreed = samples.map((sample) => sample.renderAhead);
      forget();
      return agreed;
    },
    sampleSoon: (sample) => {
      soon ??= setTimeout(() => {
        soon = undefined;
        sample();
      }, sampleSpacingMs);
    },
    whenRead: async () => {
      if (waits()) {
        await published.whenPublished(readWaitMs() + publishSlackMs);
      }
    },
    forget,
  };
};
