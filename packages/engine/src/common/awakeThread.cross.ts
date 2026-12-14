const wakeIntervalMs = 400;

export type AwakeThread = {
  setActive: (active: boolean) => void;
};

export const createAwakeThread = (
  keepAwake: boolean,
  wake: () => void = () => undefined,
): AwakeThread => {
  let timer: ReturnType<typeof setInterval> | undefined = undefined;

  return {
    setActive: (active) => {
      clearInterval(timer);
      timer =
        active && keepAwake ? setInterval(wake, wakeIntervalMs) : undefined;
    },
  };
};
