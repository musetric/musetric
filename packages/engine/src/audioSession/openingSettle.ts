import { isWebKit } from '../common/webKit.js';
import { readDesktopSystem } from './desktopSystem.js';

const pollMs = 20;
const stallMs = 100;
const dropAfterMs = 3000;
const quietMs = 1250;
const limitMs = 8000;

export type OpeningSample = {
  nowMs: number;
  contextTime: number;
  running: boolean;
};

export type OpeningWatch = (sample: OpeningSample) => boolean;

export const createOpeningWatch = (openedAtMs: number): OpeningWatch => {
  let advanced: { time: number; atMs: number } | undefined = undefined;
  let stalledSinceMs: number | undefined = undefined;
  let droppedAtMs: number | undefined = undefined;

  return (sample) => {
    const { nowMs, contextTime, running } = sample;
    if (nowMs - openedAtMs >= limitMs) {
      return true;
    }
    if (!running) {
      advanced = undefined;
      stalledSinceMs = undefined;
      return false;
    }
    if (advanced === undefined || contextTime !== advanced.time) {
      if (
        stalledSinceMs !== undefined &&
        stalledSinceMs - openedAtMs >= dropAfterMs
      ) {
        droppedAtMs = nowMs;
      }
      stalledSinceMs = undefined;
      advanced = { time: contextTime, atMs: nowMs };
    } else if (nowMs - advanced.atMs >= stallMs) {
      stalledSinceMs = advanced.atMs;
    }
    return (
      droppedAtMs !== undefined &&
      stalledSinceMs === undefined &&
      nowMs - droppedAtMs >= quietMs
    );
  };
};

export type OpeningSettle = {
  isSettled: () => boolean;
  whenSettled: () => Promise<void>;
  stop: () => void;
};

const settled: OpeningSettle = {
  isSettled: () => true,
  whenSettled: async () => Promise.resolve(),
  stop: () => undefined,
};

export const settleOpening = (
  getContext: () => AudioContext,
): OpeningSettle => {
  if (!isWebKit() || readDesktopSystem() !== 'macos') {
    return settled;
  }
  const done = Promise.withResolvers<void>();
  const watch = createOpeningWatch(performance.now());
  let ready = false;
  let timer: ReturnType<typeof setInterval> | undefined = undefined;
  const finish = () => {
    clearInterval(timer);
    ready = true;
    done.resolve();
  };
  timer = setInterval(() => {
    const context = getContext();
    const quiet = watch({
      nowMs: performance.now(),
      contextTime: context.currentTime,
      running: context.state === 'running',
    });
    if (quiet) {
      finish();
    }
  }, pollMs);
  return {
    isSettled: () => ready,
    whenSettled: async () => done.promise,
    stop: finish,
  };
};
