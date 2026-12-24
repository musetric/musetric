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

export type LaidTake = {
  takeId: string;
  movedFrames: number;
};

export type TakeChanges = {
  of: (takeId: string) => TakeChange;
  start: (
    takeId: string,
    change: TakeChange,
    show: () => void,
  ) => StartedTakeChange;
  lay: (place: LaidTake | undefined, show: () => void) => void;
  startReading: () => (takes: readonly { takeId: string }[]) => void;
  clear: () => void;
};

export const createTakeChanges = (): TakeChanges => {
  let kept: KeptChange[] = [];
  let laid: LaidTake | undefined = undefined;

  return {
    of: (takeId) => {
      const own = kept.filter((item) => item.takeId === takeId);
      const changed = own.reduce<TakeChange>(
        (merged, item) => ({ ...merged, ...item.change }),
        {},
      );
      return laid?.takeId === takeId
        ? { ...changed, movedFrames: laid.movedFrames }
        : changed;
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
    lay: (place, show) => {
      laid = place;
      show();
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
      laid = undefined;
    },
  };
};
