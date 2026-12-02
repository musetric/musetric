import {
  type EngineOutputClock,
  type OutputClockReading,
} from '../audioOutput/outputClock.js';
import { readAndroidClockOffset } from '../audioSession/android.js';
import { type NativeClock } from './bridge.js';

const nanosPerMs = 1_000_000;
const nanosPerSecond = 1_000_000_000;
const moveSeconds = 0.0005;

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
    },
    update: (clock) => {
      const heardMs = clock.nanos / nanosPerMs - offsetMs;
      const reading = {
        clockOffset:
          clock.frame / sampleRate - (performance.timeOrigin + heardMs) / 1000,
        renderAhead: Math.max(
          0,
          (clock.written - clock.frame) / sampleRate -
            (clock.readNanos - clock.nanos) / nanosPerSecond,
        ),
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
