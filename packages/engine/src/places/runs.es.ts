import {
  farthestDistance,
  measureDistance,
  type Miss,
  nearDistance,
  unitCents,
  unitSeconds,
} from './distance.es.js';
import { type NoteMiss } from './noteMiss.es.js';
import { type StepSpan } from './pitch.es.js';

const joinSeconds = 0.5;
const mistakeJoinSeconds = 1;
const longestMistakeSeconds = 4;
const leastPlaceSeconds = 0.3;
const longestPlaceSeconds = 1.5;
const leastPlaceWeight = 0.8;

export type MissKind = 'pitch' | 'time';

export type MissRun = StepSpan &
  Miss & {
    kind: MissKind;
    sungSteps: number;
    distance: number;
  };

export const weighMiss = (miss: Miss): Pick<MissRun, 'kind' | 'distance'> => ({
  kind:
    Math.abs(miss.cents) / unitCents >= Math.abs(miss.lateSeconds) / unitSeconds
      ? 'pitch'
      : 'time',
  distance: Math.min(farthestDistance, measureDistance(miss)),
});

export const weighRun = (run: MissRun, stepSeconds: number): number =>
  run.distance * Math.min(run.sungSteps * stepSeconds, longestPlaceSeconds);

export const isPlace = (run: MissRun, stepSeconds: number): boolean =>
  run.sungSteps * stepSeconds >= leastPlaceSeconds &&
  weighRun(run, stepSeconds) >= leastPlaceWeight;

const toRun = (miss: NoteMiss): MissRun => ({
  ...miss,
  ...weighMiss(miss),
  sungSteps: miss.to - miss.from,
});

const getDirection = (run: MissRun): number =>
  Math.sign(run.kind === 'pitch' ? run.cents : run.lateSeconds);

const joinRuns = (left: MissRun, right: MissRun): MissRun => {
  const sungSteps = left.sungSteps + right.sungSteps;
  const mean = (key: 'cents' | 'lateSeconds' | 'distance') =>
    (left[key] * left.sungSteps + right[key] * right.sungSteps) / sungSteps;
  return {
    from: left.from,
    to: right.to,
    kind: left.kind,
    sungSteps,
    cents: mean('cents'),
    lateSeconds: mean('lateSeconds'),
    distance: mean('distance'),
  };
};

const joinNeighbours = (
  runs: readonly MissRun[],
  isOne: (left: MissRun, right: MissRun) => boolean,
): MissRun[] => {
  const joined: MissRun[] = [];
  for (const run of runs) {
    const last = joined.at(-1);
    if (
      last?.kind === run.kind &&
      getDirection(last) === getDirection(run) &&
      isOne(last, run)
    ) {
      joined[joined.length - 1] = joinRuns(last, run);
    } else {
      joined.push(run);
    }
  }
  return joined;
};

const listFarStretches = (misses: readonly NoteMiss[]): MissRun[][] => {
  const stretches: MissRun[][] = [[]];
  for (const miss of misses) {
    const run = toRun(miss);
    if (run.distance < nearDistance) {
      stretches.push([]);
    } else {
      stretches[stretches.length - 1].push(run);
    }
  }
  return stretches;
};

export const listRuns = (
  misses: readonly NoteMiss[],
  stepSeconds: number,
  explain: (run: MissRun) => MissRun,
): MissRun[] => {
  const isRun = (left: MissRun, right: MissRun) =>
    (right.from - left.to) * stepSeconds <= joinSeconds;
  const isMistake = (left: MissRun, right: MissRun) =>
    (right.from - left.to) * stepSeconds <= mistakeJoinSeconds &&
    (right.to - left.from) * stepSeconds <= longestMistakeSeconds;
  return listFarStretches(misses).flatMap((stretch) =>
    joinNeighbours(joinNeighbours(stretch, isRun).map(explain), isMistake),
  );
};
