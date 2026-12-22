type RetryWakeOptions = {
  playing: () => boolean;
  nextRetryAt: (now: number) => number | undefined;
  render: () => void;
};

export const createRetryWake = (options: RetryWakeOptions) => {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    cancel,
    schedule: () => {
      cancel();
      if (options.playing()) return;
      const now = performance.now();
      const at = options.nextRetryAt(now);
      if (at === undefined) return;
      timer = setTimeout(
        () => {
          timer = undefined;
          if (!options.playing()) options.render();
        },
        Math.max(0, at - now),
      );
    },
  };
};
