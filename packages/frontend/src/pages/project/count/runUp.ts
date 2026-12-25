const minSeconds = 3;
const toleranceSeconds = 0.02;
const fallbackBeatSeconds = 0.6;
const nearBeatCount = 9;
const minLastBeatShare = 0.3;

const getBeatSeconds = (beats: readonly number[], endsAt: number): number => {
  const earlier = beats.filter((beat) => beat < endsAt);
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
  endsAt: number;
};

export type RunUpPlace = RunUp & {
  tempoRatio: number;
};

export const getRunUp = (place: RunUpPlace): RunUp => {
  const { beats, endsAt, tempoRatio } = place;
  const beatSeconds = getBeatSeconds(beats, endsAt);
  const latestStart = endsAt - minSeconds * tempoRatio;
  const latestBeat = endsAt - beatSeconds * minLastBeatShare;
  const earlier = [
    ...getBeatsBeforeSong(beats.at(0) ?? endsAt, beatSeconds, latestStart),
    ...beats,
  ].filter((beat) => beat <= latestBeat);
  const start = earlier.findLastIndex(
    (beat) => beat <= latestStart + toleranceSeconds,
  );
  return { beats: earlier.slice(start), endsAt };
};

export const getRunUpFigure = (runUp: RunUp, time: number): number => {
  const { beats } = runUp;
  const passed = beats.filter((beat) => beat <= time).length;
  return Math.min(beats.length, beats.length - passed + 1);
};

const getShare = (from: number, to: number, time: number): number =>
  Math.min(1, Math.max(0, (time - from) / (to - from)));

export const getRunUpShare = (runUp: RunUp, time: number): number =>
  getShare(runUp.beats[0], runUp.endsAt, time);

export const getLastBeatShare = (runUp: RunUp, time: number): number =>
  getShare(runUp.beats[runUp.beats.length - 1], runUp.endsAt, time);
