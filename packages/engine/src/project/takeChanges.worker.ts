import { type TakeChange } from './takeChange.cross.js';

export type TakeChanges = {
  of: (takeId: string) => TakeChange;
  keep: (takeId: string, change: TakeChange) => void;
  settle: (takeId: string) => void;
  startReading: () => () => void;
  clear: () => void;
};

export const createTakeChanges = (): TakeChanges => {
  const changes = new Map<string, TakeChange>();
  const settled = new Set<string>();

  return {
    of: (takeId) => changes.get(takeId) ?? {},
    keep: (takeId, change) => {
      changes.set(takeId, { ...changes.get(takeId), ...change });
      settled.delete(takeId);
    },
    settle: (takeId) => {
      settled.add(takeId);
    },
    startReading: () => {
      const known = [...settled];
      return () => {
        for (const takeId of known) {
          if (settled.delete(takeId)) {
            changes.delete(takeId);
          }
        }
      };
    },
    clear: () => {
      changes.clear();
      settled.clear();
    },
  };
};
