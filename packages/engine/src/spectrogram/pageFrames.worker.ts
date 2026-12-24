import { type AnimationFrames } from '@musetric/utils/cross/animationFrameLoop';

const frameMs = 1000 / 60;
const awayMs = 25;
const leastGapMs = 4;

export type PageFrames = AnimationFrames & {
  arrive: () => void;
};

export const createPageFrames = (): PageFrames => {
  let timer: number | undefined = undefined;
  let waiting: (() => void) | undefined = undefined;
  let away = false;
  let began = 0;

  const runWaiting = () => {
    if (!waiting) return;
    clearTimeout(timer);
    began = performance.now();
    const run = waiting;
    waiting = undefined;
    run();
  };

  return {
    arrive: () => {
      away = false;
      if (performance.now() - began >= leastGapMs) {
        runWaiting();
      }
    },
    request: (run) => {
      waiting = run;
      timer = setTimeout(
        () => {
          away = true;
          runWaiting();
        },
        away ? frameMs : awayMs,
      );
      return timer;
    },
    cancel: (handle) => {
      clearTimeout(handle);
      waiting = undefined;
    },
  };
};
