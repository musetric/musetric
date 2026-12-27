import { type EngineOutputClock } from '../audioOutput/outputClock.js';
import { type OutputClockReading } from '../audioOutput/publishedReading.js';
import { toEpochMs } from '../common/epochTime.cross.js';
import { type NativeClock } from './bridge.js';

const nanosPerMs = 1_000_000;
const nanosPerSecond = 1_000_000_000;
const moveSeconds = 0.0005;
const aheadReadings = 9;

const isRepeated = (clock: NativeClock, before: NativeClock | undefined) =>
  before !== undefined &&
  clock.frame === before.frame &&
  clock.nanos === before.nanos &&
  clock.written === before.written &&
  clock.readNanos === before.readNanos;

export type NativeOutputClock = EngineOutputClock & {
  open: (clockOffsetMs: number) => void;
  close: () => void;
  update: (clock: NativeClock) => void;
  reopen: () => void;
};

export const createNativeOutputClock = (
  sampleRate: number,
): NativeOutputClock => {
  let offsetMs: number | undefined = undefined;
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let published: OutputClockReading | undefined = undefined;
  const aheads: number[] = [];
  let bufferFrames: number | undefined = undefined;
  let last: NativeClock | undefined = undefined;
  let standsAt: number | undefined = undefined;
  let readingsToRefill = 0;
  let settled: (() => void) | undefined = undefined;
  const settledPromise = new Promise<void>((resolve) => {
    settled = resolve;
  });

  const moved = (reading: OutputClockReading, burstFrames: number) => {
    const aheadSeconds =
      readingsToRefill > 0
        ? moveSeconds
        : Math.max(moveSeconds, burstFrames / sampleRate / 2);
    return (
      !published ||
      reading.processed !== published.processed ||
      Math.abs(reading.clockOffset - published.clockOffset) >= moveSeconds ||
      Math.abs(reading.renderAhead - published.renderAhead) >= aheadSeconds
    );
  };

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
      aheads.length = 0;
      last = undefined;
      standsAt = undefined;
    },
    reopen: () => {
      aheads.length = 0;
      last = undefined;
      readingsToRefill = aheadReadings;
    },
    update: (clock) => {
      if (offsetMs === undefined) {
        return;
      }
      standsAt =
        clock.stand === undefined ? undefined : clock.stand / sampleRate;
      if (isRepeated(clock, last)) {
        return;
      }
      last = clock;
      if (bufferFrames !== undefined && bufferFrames !== clock.bufferFrames) {
        readingsToRefill = aheadReadings;
      }
      bufferFrames = clock.bufferFrames;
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
      const renderAhead = Math.max(0, ...aheads);
      const reading = {
        clockOffset: clock.frame / sampleRate - toEpochMs(heardMs) / 1000,
        renderAhead,
        leastAhead: Math.max(0, renderAhead - clock.burstFrames / sampleRate),
        processed: clock.processed,
      };
      const told = moved(reading, clock.burstFrames);
      readingsToRefill = Math.max(0, readingsToRefill - 1);
      if (!told) {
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
