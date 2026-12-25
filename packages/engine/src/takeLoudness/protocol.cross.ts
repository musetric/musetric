export const heardBlockSeconds = 0.1;

export type HeardRun = {
  songSeconds: number;
  tempo: number;
  lufs: number[];
  topDb: number[];
};

export const latestOf = (heard: HeardRun, blockCount: number): HeardRun => {
  const { songSeconds, tempo, lufs, topDb } = heard;
  const cut = Math.max(0, lufs.length - blockCount);
  return {
    songSeconds: songSeconds + cut * heardBlockSeconds * tempo,
    tempo,
    lufs: lufs.slice(cut),
    topDb: topDb.slice(cut),
  };
};

export type TakeShift = {
  takeId: string;
  lateSeconds?: number;
};

export type HeardTake = TakeShift & {
  gainDb: number;
  runs: HeardRun[];
};
