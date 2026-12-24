const minSeconds = 3;
const toleranceSeconds = 0.02;
const fallbackBeatSeconds = 0.6;
const nearBeatCount = 9;
const minLastBeatShare = 0.3;

const getBeatSeconds = (beats: readonly number[], singAt: number): number => {
  const earlier = beats.filter((beat) => beat < singAt);
  const near =
    earlier.length > 1
      ? earlier.slice(-nearBeatCount)
      : beats.slice(0, nearBeatCount);
  return near.length > 1
    ? (near[near.length - 1] - near[0]) / (near.length - 1)
    : fallbackBeatSeconds;
};

const getBeatsBeforeSong = (
  firstBeat: number,
  beatSeconds: number,
  latestStart: number,
): number[] => {
  const count = Math.ceil(Math.max(0, firstBeat - latestStart) / beatSeconds);
  return Array.from(
    { length: count + 1 },
    (_, index) => firstBeat - (count + 1 - index) * beatSeconds,
  );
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
  const { beats, singAt, startBefore, tempoRatio } = place;
  const beatSeconds = getBeatSeconds(beats, singAt);
  const latestStart = Math.min(startBefore, singAt - minSeconds * tempoRatio);
  const latestBeat = singAt - beatSeconds * minLastBeatShare;
  const earlier = [
    ...getBeatsBeforeSong(beats.at(0) ?? singAt, beatSeconds, latestStart),
    ...beats,
  ].filter((beat) => beat <= latestBeat);
  const start = earlier.findLastIndex(
    (beat) => beat <= latestStart + toleranceSeconds,
  );
  return { beats: earlier.slice(start), singAt };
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
