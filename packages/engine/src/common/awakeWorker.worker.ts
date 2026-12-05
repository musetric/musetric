const wakeIntervalMs = 400;

export type AwakeWorker = {
  setActive: (active: boolean) => void;
};

export const createAwakeWorker = (): AwakeWorker => {
  let timer: ReturnType<typeof setInterval> | undefined = undefined;

  return {
    setActive: (active) => {
      clearInterval(timer);
      timer = active ? setInterval(() => undefined, wakeIntervalMs) : undefined;
    },
  };
};
