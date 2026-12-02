import {
  type EngineOutputClock,
  type OutputClockReading,
} from '../audioOutput/outputClock.js';
import { readAndroidClockOffset } from '../audioSession/android.js';
import { type NativeClock } from './bridge.js';

const nanosPerMs = 1_000_000;
const nanosPerSecond = 1_000_000_000;
const moveSeconds = 0.0005;
const aheadReadings = 9;

const readMedian = (values: readonly number[]) => {
  const sorted = values.toSorted((left, right) => left - right);
  return sorted[Math.floor(sorted.length / 2)];
};

const readMonotonicOffsetMs = (): number => {
  const offset = readAndroidClockOffset();
  if (offset === undefined) {
    throw new Error("The native engine needs the app's monotonic clock");
  }
  return offset;
};

export type NativeOutputClock = EngineOutputClock & {
  update: (clock: NativeClock) => void;
};

export const createNativeOutputClock = (
  sampleRate: number,
): NativeOutputClock => {
  const offsetMs = readMonotonicOffsetMs();
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let published: OutputClockReading | undefined = undefined;
  const aheads: number[] = [];
  let settled: (() => void) | undefined = undefined;
  const settledPromise = new Promise<void>((resolve) => {
    settled = resolve;
  });

  const moved = (reading: OutputClockReading) =>
    !published ||
    Math.abs(reading.clockOffset - published.clockOffset) >= moveSeconds ||
    Math.abs(reading.renderAhead - published.renderAhead) >= moveSeconds;

  return {
    read: () => published,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    whenSettled: async () => settledPromise,
    wake: async () => Promise.resolve(),
    setActive: () => undefined,
    attach: () => {
      published = undefined;
      aheads.length = 0;
    },
    update: (clock) => {
      const heardMs = clock.nanos / nanosPerMs - offsetMs;
      aheads.push(
        Math.max(
          0,
          (clock.written - clock.frame) / sampleRate -
            (clock.readNanos - clock.nanos) / nanosPerSecond,
        ),
      );
      if (aheads.length > aheadReadings) {
        aheads.shift();
      }
      const reading = {
        clockOffset:
          clock.frame / sampleRate - (performance.timeOrigin + heardMs) / 1000,
        renderAhead: readMedian(aheads),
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
