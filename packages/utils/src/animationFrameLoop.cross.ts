export type AnimationFrameLoop = {
  start: () => void;
  stop: () => void;
  restart: () => void;
};

export type AnimationFrames = {
  request: (run: () => void) => number;
  cancel: (handle: number) => void;
};

export const createAnimationFrameLoop = (
  run: () => Promise<boolean | void> | boolean | void,
  frames?: AnimationFrames,
): AnimationFrameLoop => {
  const request = frames?.request ?? requestAnimationFrame;
  const cancel = frames?.cancel ?? cancelAnimationFrame;
  let handle: number | undefined = undefined;
  let started = false;

  const tick = async () => {
    handle = undefined;
    if (!started) {
      return;
    }

    const result = await run();
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    if (!started || result === false) {
      started = false;
      return;
    }

    handle = request(tick);
  };

  const ref: AnimationFrameLoop = {
    start: () => {
      if (started) {
        return;
      }

      started = true;
      handle = request(tick);
    },
    stop: () => {
      started = false;
      if (handle === undefined) {
        return;
      }

      cancel(handle);
      handle = undefined;
    },
    restart: () => {
      ref.stop();
      ref.start();
    },
  };

  return ref;
};
