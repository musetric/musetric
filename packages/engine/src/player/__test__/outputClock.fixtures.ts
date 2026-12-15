import { type OutputClockReading } from '../../audioOutput/publishedReading.js';
import { type NativeOutputClock } from '../../native/outputClock.js';
import { rate } from './player.fixtures.js';
import { type StageEngineKind } from './stageEngine.fixtures.js';

const noop = (): void => undefined;
const silent = async (): Promise<void> => Promise.resolve();

export type StageOutput = {
  engine: StageEngineKind;
  latencyFrames: number;
  burstFrames: number;
};

const readFirst = (options: StageOutput): OutputClockReading => {
  const { engine, latencyFrames, burstFrames } = options;
  const clockOffset =
    (burstFrames - latencyFrames) / rate - performance.timeOrigin / 1000;
  return engine === 'native'
    ? {
        renderAhead: latencyFrames / rate,
        leastAhead: (latencyFrames - burstFrames) / rate,
        clockOffset,
      }
    : { renderAhead: (latencyFrames - burstFrames / 2) / rate, clockOffset };
};

export type StageOutputClock = {
  clock: NativeOutputClock;
  renders: () => boolean;
  stand: (ms: number) => void;
  shift: (seconds: number) => void;
};

export const createStageOutputClock = (
  options: StageOutput,
  readContextSeconds: () => number,
): StageOutputClock => {
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let reading = readFirst(options);
  let stoodMs = 0;
  let standsUntilMs = 0;
  let standsAt: number | undefined = undefined;

  const shift = (seconds: number) => {
    reading = { ...reading, clockOffset: reading.clockOffset + seconds };
    for (const listener of listeners) {
      listener(reading);
    }
  };

  const observeStand = () => {
    const contextSeconds = readContextSeconds();
    const heardSeconds =
      (performance.timeOrigin + performance.now()) / 1000 + reading.clockOffset;
    if (standsAt === undefined && heardSeconds >= contextSeconds) {
      standsAt = contextSeconds;
    }
    if (standsAt !== undefined && contextSeconds !== standsAt) {
      standsAt = undefined;
      shift(-stoodMs / 1000);
    }
  };

  return {
    clock: {
      read: () => reading,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      whenSettled: silent,
      whenRead: silent,
      wake: silent,
      setActive: noop,
      keepRunning: () => noop,
      rests: () => false,
      changeOutput: noop,
      readStand: () => {
        if (stoodMs > 0) {
          observeStand();
        }
        return standsAt;
      },
      attach: noop,
      open: noop,
      close: noop,
      update: noop,
      reopen: noop,
    },
    renders: () => performance.now() >= standsUntilMs,
    stand: (ms) => {
      stoodMs = ms;
      standsUntilMs = performance.now() + ms;
    },
    shift,
  };
};
