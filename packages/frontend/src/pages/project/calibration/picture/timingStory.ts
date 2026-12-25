import { clickWave } from './clickWave.js';
import { clampShare, easeInOut, mix, smoothStep } from './motion.js';

const unheard = 0.4;
const faintShare = 0.45;
const perBarSeconds = 0.018;
const riseSeconds = 0.13;
const gatherSeconds = 0.3;
const meetsAtSeconds = 0.45;
const meetingSeconds = 0.9;
const metAtSeconds = meetsAtSeconds + meetingSeconds;
const landSeconds = 0.1;

export const meetingRestsAtSeconds = metAtSeconds + 1;

export type TimingBar = {
  light: number;
  grown: number;
  lateSeconds?: number;
};

const wholeBars: readonly TimingBar[] = clickWave.map(() => ({
  light: 1,
  grown: 1,
}));
const stillBars: readonly TimingBar[] = clickWave.map(() => ({
  light: unheard,
  grown: 0,
}));

export type TimingPicture = {
  clicks: number;
  voices: number;
  number: number;
  ruler: number;
  centered: number;
  fitting: number;
  landed: number;
  gapSeconds: number;
  toldSeconds: number;
  bars: readonly TimingBar[];
};

const nothing: TimingPicture = {
  clicks: 0,
  voices: 0,
  number: 0,
  ruler: 0,
  centered: 0,
  fitting: 0,
  landed: 0,
  gapSeconds: 0,
  toldSeconds: 0,
  bars: stillBars,
};

export type TimingScene = 'ask' | 'run' | 'met' | 'failed' | 'hand' | 'take';

export type TimingClick = {
  playedAt?: number;
  heardAt?: number;
  lateSeconds?: number;
  faint?: boolean;
};

export type TimingMoment = {
  scene: TimingScene;
  sceneSeconds: number;
  now: number;
  delaySeconds: number;
  gapSeconds: number;
  clicks: readonly TimingClick[];
};

const getRise = (
  moment: TimingMoment,
  at: number | undefined,
  place: number,
) =>
  at === undefined
    ? 0
    : smoothStep(
        ((moment.now - at) / 1000 - place * perBarSeconds) / riseSeconds,
      );

const getRunBars = (moment: TimingMoment): readonly TimingBar[] =>
  clickWave.map((bar) => {
    const { click, place } = bar;
    const { playedAt, heardAt, lateSeconds, faint } =
      moment.clicks[click] ?? {};
    const heard = getRise(moment, heardAt, place);
    return {
      light: mix(unheard, 1, getRise(moment, playedAt, place)),
      grown: faint ? heard * faintShare : heard,
      lateSeconds,
    };
  });

const getMedian = (values: number[]): number | undefined =>
  values.toSorted((one, other) => one - other)[Math.floor(values.length / 2)];

const getHeardSeconds = (moment: TimingMoment): number | undefined =>
  getMedian(
    moment.clicks.flatMap((click) =>
      click.lateSeconds === undefined ? [] : [click.lateSeconds],
    ),
  );

const getRunPicture = (moment: TimingMoment): TimingPicture => {
  const heardAt = Math.min(
    ...moment.clicks.map((click) => click.heardAt ?? Infinity),
  );
  const told = clampShare((moment.now - heardAt) / 1000 / riseSeconds);
  const gapSeconds = getHeardSeconds(moment) ?? moment.delaySeconds;
  return {
    ...nothing,
    clicks: 1,
    number: told,
    ruler: told,
    gapSeconds,
    toldSeconds: gapSeconds,
    bars: getRunBars(moment),
  };
};

const getMetPicture = (moment: TimingMoment): TimingPicture => {
  const { delaySeconds, clicks } = moment;
  const measured = clicks.some((click) => click.heardAt !== undefined);
  const sceneSeconds = measured ? moment.sceneSeconds : meetingRestsAtSeconds;
  const together = easeInOut((sceneSeconds - meetsAtSeconds) / meetingSeconds);
  const gathered = easeInOut(sceneSeconds / gatherSeconds);
  const since = Math.max(0, sceneSeconds - metAtSeconds) / landSeconds;
  const bars = measured ? getRunBars(moment) : wholeBars;
  return {
    ...nothing,
    clicks: 1,
    number: 1,
    ruler: 1,
    centered: together,
    fitting: clampShare((sceneSeconds - metAtSeconds + 0.1) / 0.35),
    landed: since * Math.exp(1 - since),
    gapSeconds: delaySeconds * (1 - together),
    toldSeconds: delaySeconds,
    bars: bars.map((bar) => ({
      light: mix(bar.light, 1, gathered),
      grown: mix(bar.grown, 1, gathered),
      lateSeconds:
        mix(bar.lateSeconds ?? delaySeconds, delaySeconds, gathered) *
        (1 - together),
    })),
  };
};

export const getTimingPicture = (moment: TimingMoment): TimingPicture => {
  const { gapSeconds } = moment;
  const still = { ...nothing, gapSeconds, toldSeconds: moment.delaySeconds };
  const pictures: Record<TimingScene, () => TimingPicture> = {
    ask: () => still,
    run: () => getRunPicture(moment),
    met: () => getMetPicture(moment),
    failed: () => ({ ...getRunPicture(moment), number: 0, ruler: 0 }),
    hand: () => ({
      ...still,
      clicks: 1,
      number: 1,
      ruler: 1,
      bars: wholeBars,
    }),
    take: () => ({ ...still, voices: 1, number: 1, centered: 1 }),
  };
  return pictures[moment.scene]();
};

export const mixTimingPictures = (
  from: TimingPicture,
  to: TimingPicture,
  share: number,
): TimingPicture => {
  if (share >= 1) {
    return to;
  }
  const mixed = (
    key: Exclude<keyof TimingPicture, 'bars' | 'gapSeconds' | 'toldSeconds'>,
  ): number => mix(from[key], to[key], share);
  const fromSeen = from.clicks + from.voices > 0;
  const gapSeconds = fromSeen
    ? mix(from.gapSeconds, to.gapSeconds, share)
    : to.gapSeconds;
  return {
    clicks: mixed('clicks'),
    voices: mixed('voices'),
    number: mixed('number'),
    ruler: mixed('ruler'),
    centered: fromSeen ? mixed('centered') : to.centered,
    fitting: mixed('fitting'),
    landed: mixed('landed'),
    gapSeconds,
    toldSeconds: to.toldSeconds,
    bars: to.bars.map((bar, index) => {
      const before = from.bars[index];
      const beforeLate = before.lateSeconds ?? from.gapSeconds;
      return {
        light: mix(before.light, bar.light, share),
        grown: mix(before.grown, bar.grown, share),
        lateSeconds:
          bar.lateSeconds === undefined && bar.grown < 1
            ? beforeLate
            : mix(beforeLate, bar.lateSeconds ?? to.gapSeconds, share),
      };
    }),
  };
};
