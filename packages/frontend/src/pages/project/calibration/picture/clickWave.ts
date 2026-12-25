type Swell = { height: number; barCount: number };

const swells: Swell[] = [
  { height: 0.62, barCount: 9 },
  { height: 1, barCount: 12 },
  { height: 0.56, barCount: 8 },
  { height: 0.86, barCount: 10 },
  { height: 0.44, barCount: 7 },
];

const frontShare = 0.62;
const fall = 1.3;
const ripple = 0.1;
const least = 0.07;

const getRipple = (swell: number, bar: number) =>
  1 + ripple * Math.cos(bar * 2.3 + swell * 9);

const getLevel = (swell: number, bar: number): number => {
  const { height, barCount } = swells[swell];
  const fallen = (1 - (bar - 1) / barCount) ** fall;
  const share =
    bar === 0
      ? frontShare
      : (fallen * getRipple(swell, bar)) / getRipple(swell, 1);
  return Math.max(least, height * share);
};

export type ClickWaveBar = {
  click: number;
  place: number;
  level: number;
};

export const clickWave: readonly ClickWaveBar[] = swells.flatMap(
  (swell, click) =>
    Array.from({ length: swell.barCount }, (_, place) => ({
      click,
      place,
      level: getLevel(click, place),
    })),
);
