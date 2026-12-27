import { clickWave } from './clickWave.js';
import { clampShare, mix, smoothStep } from './motion.js';

const unheard = 0.4;
const faintShare = 0.45;
const perBarSeconds = 0.018;
const riseSeconds = 0.13;
const landSeconds = 0.1;
const greenLeadSeconds = 0.1;
const greenSeconds = 0.35;
const partSeconds = 0.16;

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
const roughBars: readonly TimingBar[] = clickWave.map((_, index) => ({
  light: 1,
  grown: 0.8 + 0.3 * Math.sin(index * 2.4) + 0.25 * Math.cos(index * 5.3),
}));

export type TimingPicture = {
  number: number;
  ruler: number;
  fitting: number;
  landed: number;
  gapSeconds: number;
  toldSeconds: number;
  bars: readonly TimingBar[];
};

const nothing: TimingPicture = {
  number: 0,
  ruler: 0,
  fitting: 0,
  landed: 0,
  gapSeconds: 0,
  toldSeconds: 0,
  bars: stillBars,
};

export type TimingScene = 'ask' | 'run' | 'laid';

export type TimingClick = {
  playedAt?: number;
  heardAt?: number;
  lateSeconds?: number;
  faint?: boolean;
};

export type TimingMeeting = {
  met: boolean;
  seconds: number;
};

export type TimingMoment = {
  scene: TimingScene;
  now: number;
  delaySeconds: number;
  gapSeconds: number;
  sure: boolean;
  numberLeft: boolean;
  meeting: TimingMeeting;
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
    number: told,
    ruler: told,
    gapSeconds,
    toldSeconds: gapSeconds,
    bars: getRunBars(moment),
  };
};

const getGreen = (meeting: TimingMeeting): number =>
  meeting.met
    ? clampShare((meeting.seconds + greenLeadSeconds) / greenSeconds)
    : 1 - clampShare(meeting.seconds / partSeconds);

const getLaidPicture = (moment: TimingMoment): TimingPicture => {
  const { meeting, sure, gapSeconds, delaySeconds, numberLeft } = moment;
  const since = meeting.met ? Math.max(0, meeting.seconds) / landSeconds : 0;
  return {
    number: numberLeft ? 0 : 1,
    ruler: 1,
    fitting: sure ? getGreen(meeting) : 0,
    landed: since * Math.exp(1 - since),
    gapSeconds,
    toldSeconds: delaySeconds,
    bars: sure ? wholeBars : roughBars,
  };
};

export const getTimingPicture = (moment: TimingMoment): TimingPicture => {
  const pictures: Record<TimingScene, () => TimingPicture> = {
    ask: () => ({ ...nothing, gapSeconds: moment.delaySeconds }),
    run: () => getRunPicture(moment),
    laid: () => getLaidPicture(moment),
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
    key: Exclude<keyof TimingPicture, 'bars' | 'toldSeconds'>,
  ): number => mix(from[key], to[key], share);
  return {
    number: mixed('number'),
    ruler: mixed('ruler'),
    fitting: mixed('fitting'),
    landed: mixed('landed'),
    gapSeconds: mixed('gapSeconds'),
    toldSeconds: to.toldSeconds,
    bars: to.bars.map((bar, index) => {
      const before = from.bars[index];
      const beforeLate = before.lateSeconds ?? from.gapSeconds;
      return {
        light: mix(before.light, bar.light, share),
        grown: mix(before.grown, bar.grown, share),
        lateSeconds:
          bar.lateSeconds === undefined && bar.grown === 0
            ? beforeLate
            : mix(beforeLate, bar.lateSeconds ?? to.gapSeconds, share),
      };
    }),
  };
};
