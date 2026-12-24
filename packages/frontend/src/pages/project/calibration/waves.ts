export const wavesSize = 140;
export const wavesMiddle = 80;
export const playedColor = 'rgb(125,125,125)';

const tallest = 30;
const least = 0.6;
const barStep = 3.4;
const clickSeconds = 0.08;

export type LevelAt = (seconds: number) => number;

export type WavesPlace = {
  start: number;
  second: number;
  end?: number;
};

export const getBarsPath = (levelAt: LevelAt, place: WavesPlace): string => {
  const { start, second, end = wavesSize } = place;
  const count = Math.floor((end - start) / barStep);
  return Array.from({ length: count }, (_, index) => {
    const height = levelAt((index * barStep) / second) * tallest;
    const x = start + index * barStep;
    return height > least
      ? `M${x} ${wavesMiddle - height}V${wavesMiddle + height}`
      : '';
  }).join('');
};

export const getPlayedLevel: LevelAt = (seconds) =>
  seconds < clickSeconds ? 1 - (0.3 * seconds) / clickSeconds : 0;

export const getHeardLevel: LevelAt = (seconds) =>
  seconds < clickSeconds
    ? 0.85
    : 0.6 * Math.exp((clickSeconds - seconds) / 0.055);

export const getDistancePath = (start: number, end: number): string =>
  `M${start} 37V45M${start} 41H${end}M${end} 37V45`;
