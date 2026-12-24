import { freeMs } from './freeTime.js';

const aloneMs = 1000;
const askedMs = 500;

type Unsubscribe = () => void;

export type LookAsideOptions = {
  readAside: () => number;
  setAside: (aside: number) => void;
  isMoving: () => boolean;
  subscribeMoving: (callback: () => void) => Unsubscribe;
};

export type LookAside = {
  hold: () => void;
  release: () => void;
  touch: () => void;
  comeBack: () => void;
  end: () => void;
  dispose: () => void;
};

export const createLookAside = (options: LookAsideOptions): LookAside => {
  const { readAside, setAside, isMoving, subscribeMoving } = options;
  let held = false;
  let free: ReturnType<typeof setTimeout> | undefined = undefined;
  let glide: number | undefined = undefined;

  const rest = () => {
    clearTimeout(free);
    free = undefined;
    if (glide !== undefined) {
      cancelAnimationFrame(glide);
      glide = undefined;
    }
  };

  const glideBack = (durationMs: number) => {
    rest();
    const from = readAside();
    if (from === 0) return;
    const started = performance.now();
    let shown = from;
    const step = (now: number) => {
      glide = undefined;
      if (readAside() !== shown) return;
      const progress = Math.min(1, Math.max(0, now - started) / durationMs);
      shown =
        progress < 1 ? from * (0.5 + 0.5 * Math.cos(Math.PI * progress)) : 0;
      setAside(shown);
      if (progress < 1) {
        glide = requestAnimationFrame(step);
      }
    };
    glide = requestAnimationFrame(step);
  };

  const wait = () => {
    rest();
    if (held || !isMoving() || readAside() === 0) return;
    free = setTimeout(() => {
      glideBack(aloneMs);
    }, freeMs);
  };

  const end = () => {
    rest();
    setAside(0);
  };

  const unsubscribeMoving = subscribeMoving(() => {
    if (glide === undefined) {
      wait();
    }
  });

  return {
    hold: () => {
      held = true;
      rest();
    },
    release: () => {
      held = false;
      wait();
    },
    touch: wait,
    comeBack: () => {
      glideBack(askedMs);
    },
    end,
    dispose: () => {
      unsubscribeMoving();
      end();
    },
  };
};
