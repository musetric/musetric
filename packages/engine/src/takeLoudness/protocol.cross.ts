export const heardBlockSeconds = 0.1;

export type HeardRun = {
  songSeconds: number;
  tempo: number;
  lufs: number[];
};

export type TakeShift = {
  takeId: string;
  lateSeconds?: number;
};

export type HeardTake = TakeShift & {
  gainDb: number;
  runs: HeardRun[];
};
