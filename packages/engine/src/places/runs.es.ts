import {
  farthestDistance,
  measureDistance,
  type Miss,
  unitCents,
  unitSeconds,
} from './distance.es.js';
import { type NoteMiss } from './noteMiss.es.js';
import { type StepSpan } from './pitch.es.js';

const joinSeconds = 0.5;
const nearDistance = 1;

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

export const listRuns = (
  misses: readonly NoteMiss[],
  stepSeconds: number,
): MissRun[] => {
  const runs: MissRun[] = [];
  let open = false;
  for (const miss of misses) {
    const run = toRun(miss);
    const last = runs.at(-1);
    if (run.distance < nearDistance) {
      open = false;
    } else if (
      open &&
      last?.kind === run.kind &&
      getDirection(last) === getDirection(run) &&
      (run.from - last.to) * stepSeconds <= joinSeconds
    ) {
      runs[runs.length - 1] = joinRuns(last, run);
    } else {
      runs.push(run);
      open = true;
    }
  }
  return runs;
};
