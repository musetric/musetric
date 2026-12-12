export type Listen<Told extends unknown[]> = (
  listener: (...told: Told) => void,
) => () => void;

export type Listeners<Told extends unknown[]> = {
  listen: Listen<Told>;
  tell: (...told: Told) => void;
};

export const createListeners = <Told extends unknown[]>(): Listeners<Told> => {
  const listeners = new Set<(...told: Told) => void>();
  return {
    listen: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    tell: (...told) => {
      for (const listener of listeners) {
        listener(...told);
      }
    },
  };
};
