import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type OutputClockReading } from '../audioOutput/publishedReading.js';
import { toEpochMs } from '../common/epochTime.cross.js';
import { type NativeClock } from './bridge.js';

const nanosPerMs = 1_000_000;
const offsetStepSeconds = 0.0005;
const aheadStepSeconds = 0.001;

export type NativeOutputClock = EngineOutputClock & {
  open: (clockOffsetMs: number) => void;
  close: () => void;
  update: (clock: NativeClock) => void;
};

export const createNativeOutputClock = (
  sampleRate: number,
): NativeOutputClock => {
  let offsetMs: number | undefined = undefined;
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let published: OutputClockReading | undefined = undefined;
  let standsAt: number | undefined = undefined;
  let settled: (() => void) | undefined = undefined;
  const settledPromise = new Promise<void>((resolve) => {
    settled = resolve;
  });

  const steadyAhead = (told: number) =>
    published && Math.abs(told - published.renderAhead) < aheadStepSeconds
      ? published.renderAhead
      : told;

  const moved = (reading: OutputClockReading) =>
    !published ||
    reading.processed !== published.processed ||
    reading.renderAhead !== published.renderAhead ||
    Math.abs(reading.clockOffset - published.clockOffset) >= offsetStepSeconds;

  return {
    read: () => published,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    whenSettled: async () => settledPromise,
    whenRead: async () => Promise.resolve(),
    wake: async () => Promise.resolve(),
    setActive: () => undefined,
    keepRunning: () => () => undefined,
    rests: () => false,
    leave: () => undefined,
    comeBack: () => undefined,
    changeOutput: () => undefined,
    readStand: () => standsAt,
    attach: () => undefined,
    open: (clockOffsetMs) => {
      offsetMs = clockOffsetMs;
    },
    close: () => {
      published = undefined;
      standsAt = undefined;
    },
    update: (clock) => {
      if (offsetMs === undefined) {
        return;
      }
      standsAt =
        clock.stand === undefined ? undefined : clock.stand / sampleRate;
      const heardMs = clock.nanos / nanosPerMs - offsetMs;
      const renderAhead = steadyAhead(clock.aheadFrames / sampleRate);
      const reading = {
        clockOffset: clock.frame / sampleRate - toEpochMs(heardMs) / 1000,
        renderAhead,
        leastAhead: Math.max(0, renderAhead - clock.burstFrames / sampleRate),
        processed: clock.processed,
      };
      if (!moved(reading)) {
        return;
      }
      published = reading;
      settled?.();
      for (const listener of listeners) {
        listener(reading);
      }
    },
  };
};
