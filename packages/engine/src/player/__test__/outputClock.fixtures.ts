import { type OutputClockReading } from '../../audioOutput/publishedReading.js';
import { readEpochMs, toEpochMs } from '../../common/epochTime.cross.js';
import { type NativeOutputClock } from '../../native/outputClock.js';
import { rate } from './player.fixtures.js';
import { type StageEngineKind } from './stageEngine.fixtures.js';

const noop = (): void => undefined;
const silent = async (): Promise<void> => Promise.resolve();

export type StageOutput = {
  engine: StageEngineKind;
  latencyFrames: number;
  burstFrames: number;
  tellsStandMs?: number;
};

const readFirst = (options: StageOutput): OutputClockReading => {
  const { engine, latencyFrames, burstFrames } = options;
  const clockOffset =
    (burstFrames - latencyFrames) / rate - toEpochMs(0) / 1000;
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
  stand: (ms: number) => number;
  shift: (seconds: number) => void;
};

export const createStageOutputClock = (
  options: StageOutput,
  readContextSeconds: () => number,
): StageOutputClock => {
  const native = options.engine === 'native';
  const tellsStandMs = options.tellsStandMs ?? 0;
  const listeners = new Set<(reading: OutputClockReading) => void>();
  let reading = readFirst(options);
  let stoodMs = 0;
  let standsUntilMs = 0;
  let standsAt: number | undefined = undefined;
  let renderedMs = 0;
  let stoodUntold = false;

  const shift = (seconds: number) => {
    reading = { ...reading, clockOffset: reading.clockOffset + seconds };
    for (const listener of listeners) {
      listener(reading);
    }
  };

  const observeNativeStand = () => {
    const nowMs = performance.now();
    if (nowMs >= standsUntilMs) {
      return;
    }
    if (standsAt === undefined && nowMs >= renderedMs + tellsStandMs) {
      standsAt = toEpochMs(renderedMs) / 1000 + reading.clockOffset;
    }
  };

  const renderNative = () => {
    const rendering = performance.now() >= standsUntilMs;
    if (!rendering) {
      return false;
    }
    renderedMs = performance.now();
    if (stoodUntold) {
      stoodUntold = false;
      standsAt = undefined;
      shift(-stoodMs / 1000);
    }
    return true;
  };

  const observeStand = () => {
    const contextSeconds = readContextSeconds();
    const heardSeconds = readEpochMs() / 1000 + reading.clockOffset;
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
      leave: noop,
      comeBack: noop,
      changeOutput: noop,
      readStand: () => {
        if (native) {
          observeNativeStand();
        } else if (stoodMs > 0) {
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
    renders: () =>
      native ? renderNative() : performance.now() >= standsUntilMs,
    stand: (ms) => {
      stoodMs = ms;
      standsUntilMs = performance.now() + ms;
      stoodUntold = native;
      return renderedMs;
    },
    shift,
  };
};
