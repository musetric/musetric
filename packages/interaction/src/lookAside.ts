import { freeMs } from './freeTime.js';

type Unsubscribe = () => void;

export type LookAsideOptions = {
  isAside: () => boolean;
  comeBack: () => void;
  isMoving: () => boolean;
  subscribeMoving: (callback: () => void) => Unsubscribe;
};

export type LookAside = {
  hold: () => void;
  release: () => void;
  touch: () => void;
  dispose: () => void;
};

export const createLookAside = (options: LookAsideOptions): LookAside => {
  const { isAside, comeBack, isMoving, subscribeMoving } = options;
  let held = false;
  let free: ReturnType<typeof setTimeout> | undefined = undefined;

  const wait = () => {
    clearTimeout(free);
    if (held || !isMoving() || !isAside()) return;
    free = setTimeout(comeBack, freeMs);
  };

  const unsubscribeMoving = subscribeMoving(wait);

  return {
    hold: () => {
      held = true;
      clearTimeout(free);
    },
    release: () => {
      held = false;
      wait();
    },
    touch: wait,
    dispose: () => {
      unsubscribeMoving();
      clearTimeout(free);
    },
  };
};
