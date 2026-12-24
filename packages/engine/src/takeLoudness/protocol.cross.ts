export const heardBlockSeconds = 0.1;

export type HeardRun = {
  songSeconds: number;
  tempo: number;
  lufs: number[];
};

export type HeardTake = {
  takeId: string;
  runs: HeardRun[];
};
