const minSeconds = 3;
const toleranceSeconds = 0.02;
const fallbackBeatSeconds = 0.6;
const nearBeatCount = 9;
const minLastBeatShare = 0.3;

const getBeatSeconds = (beats: readonly number[]): number => {
  const near = beats.slice(-nearBeatCount);
  return near.length > 1
    ? (near[near.length - 1] - near[0]) / (near.length - 1)
    : fallbackBeatSeconds;
};

export type RunUp = {
  beats: readonly number[];
  singAt: number;
};

export type RunUpPlace = {
  beats: readonly number[];
  singAt: number;
  startBefore: number;
  tempoRatio: number;
};

export const getRunUp = (place: RunUpPlace): RunUp => {
  const { singAt, startBefore, tempoRatio } = place;
  const earlier = place.beats.filter((beat) => beat < singAt);
  const beatSeconds = getBeatSeconds(earlier);
  const last = earlier.at(-1);
  if (last !== undefined && singAt - last < beatSeconds * minLastBeatShare) {
    earlier.pop();
  }
  const latestStart = Math.min(startBefore, singAt - minSeconds * tempoRatio);
  const beats: number[] = [];
  let start = singAt;
  do {
    start = earlier.pop() ?? start - beatSeconds;
    beats.unshift(start);
  } while (start > latestStart + toleranceSeconds);
  return { beats, singAt };
};

export const getRunUpFigure = (runUp: RunUp, time: number): number => {
  const { beats } = runUp;
  const passed = beats.filter((beat) => beat <= time).length;
  return Math.min(beats.length, beats.length - passed + 1);
};

export const getRunUpShare = (runUp: RunUp, time: number): number => {
  const { beats, singAt } = runUp;
  return Math.min(1, Math.max(0, (time - beats[0]) / (singAt - beats[0])));
};
