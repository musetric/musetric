export const runUpSeconds = 3;

export const getRunUpStart = (to: number, tempoRatio: number): number =>
  to - runUpSeconds * tempoRatio;

export type RunUp = {
  from: number;
  to: number;
};

export const getRunUpShare = (runUp: RunUp, time: number): number => {
  const { from, to } = runUp;
  return Math.min(1, Math.max(0, (time - from) / (to - from)));
};

export const getRunUpFigure = (
  runUp: RunUp,
  time: number,
): number | undefined => {
  const share = getRunUpShare(runUp, time);
  return share > 0
    ? Math.max(1, Math.ceil(runUpSeconds * (1 - share)))
    : undefined;
};

export const getLastSecondShare = (runUp: RunUp, time: number): number =>
  Math.max(0, 1 - runUpSeconds * (1 - getRunUpShare(runUp, time)));
