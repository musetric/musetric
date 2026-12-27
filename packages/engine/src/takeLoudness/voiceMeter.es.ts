import { gatedLevel } from './levels.es.js';

const steadyBlocks = 9;

export type VoiceMeter = {
  hear: (lufs: readonly number[]) => void;
  read: () => number | undefined;
};

export const createVoiceMeter = (): VoiceMeter => {
  const latest: number[] = [];
  const steady: number[] = [];

  return {
    hear: (lufs) => {
      for (const level of lufs) {
        latest.push(level);
        if (latest.length === steadyBlocks) {
          const sorted = latest.toSorted((left, right) => left - right);
          steady.push(sorted[(steadyBlocks - 1) / 2]);
          latest.shift();
        }
      }
    },
    read: () => gatedLevel(steady),
  };
};
