export type PositionListener = (frameIndex: number) => void;

export type EnginePosition = {
  read: () => number;
  readClock: () => number;
  subscribe: (listener: PositionListener) => () => void;
};

export type EnginePositionWriter = EnginePosition & {
  write: (clock: number) => void;
};

export const createEnginePosition = (): EnginePositionWriter => {
  let clock = 0;
  const listeners = new Set<PositionListener>();
  return {
    read: () => Math.max(0, clock),
    readClock: () => clock,
    write: (next) => {
      if (next === clock) {
        return;
      }
      clock = next;
      for (const listener of listeners) {
        listener(Math.max(0, next));
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};
