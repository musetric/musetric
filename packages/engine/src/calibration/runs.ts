export type CalibrationRun = {
  stopped: Promise<void>;
  isStopped: () => boolean;
};

export type CalibrationRuns = {
  calibrate: () => Promise<boolean>;
  stop: () => void;
};

export const createCalibrationRuns = (
  start: (run: CalibrationRun) => Promise<boolean>,
): CalibrationRuns => {
  let stopLast: (() => void) | undefined = undefined;
  let last: Promise<unknown> = Promise.resolve();

  const run = async (before: Promise<unknown>): Promise<boolean> => {
    const stopped = Promise.withResolvers<void>();
    let isStopped = false;
    stopLast = () => {
      isStopped = true;
      stopped.resolve();
    };
    await before;
    return start({ stopped: stopped.promise, isStopped: () => isStopped });
  };

  return {
    calibrate: async () => {
      stopLast?.();
      const own = run(last);
      last = own.catch(() => undefined);
      return own;
    },
    stop: () => {
      stopLast?.();
    },
  };
};
