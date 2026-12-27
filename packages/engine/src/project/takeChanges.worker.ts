import { type TakeChange } from './takeChange.cross.js';

type KeptChange = {
  takeId: string;
  change: TakeChange;
  accepted: boolean;
};

export type StartedTakeChange = {
  accept: () => void;
  refuse: () => void;
};

export type TakeChanges = {
  of: (takeId: string) => TakeChange;
  start: (
    takeId: string,
    change: TakeChange,
    show: () => void,
  ) => StartedTakeChange;
  startReading: () => (takes: readonly { takeId: string }[]) => void;
  clear: () => void;
};

export const createTakeChanges = (): TakeChanges => {
  let kept: KeptChange[] = [];

  return {
    of: (takeId) => {
      const own = kept.filter((item) => item.takeId === takeId);
      return own.reduce<TakeChange>(
        (merged, item) => ({ ...merged, ...item.change }),
        {},
      );
    },
    start: (takeId, change, show) => {
      const started = { takeId, change, accepted: false };
      kept = [...kept, started];
      show();
      return {
        accept: () => {
          started.accepted = true;
        },
        refuse: () => {
          kept = kept.filter((item) => item !== started);
          show();
        },
      };
    },
    startReading: () => {
      const accepted = kept.filter((item) => item.accepted);
      return (takes) => {
        const read = new Set(takes.map((take) => take.takeId));
        kept = kept.filter(
          (item) => !accepted.includes(item) || !read.has(item.takeId),
        );
      };
    },
    clear: () => {
      kept = [];
    },
  };
};
