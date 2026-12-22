type RetryWakeOptions = {
  canRender: () => boolean;
  nextRetryAt: (now: number) => number | undefined;
  render: () => void;
};

export const createRetryWake = (options: RetryWakeOptions) => {
  let timer: ReturnType<typeof setTimeout> | undefined = undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    cancel();
    if (!options.canRender()) return;
    const now = performance.now();
    const at = options.nextRetryAt(now);
    if (at === undefined) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (options.canRender()) options.render();
      },
      Math.max(0, at - now),
    );
  };
  return {
    cancel,
    schedule,
    failed: () => {
      if (!options.canRender()) return;
      options.render();
      schedule();
    },
  };
};
