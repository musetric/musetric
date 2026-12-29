import { type LaidPhrase } from './lateness.es.js';
import { type NoteMiss } from './noteMiss.es.js';
import { findOtherMoment } from './otherMoment.es.js';
import { type PitchPair } from './pitch.es.js';
import { isPlace, listRuns, type MissRun, weighMiss } from './runs.es.js';

const tellLate = (
  run: MissRun,
  phrase: LaidPhrase,
  pair: PitchPair,
): MissRun => {
  const late =
    run.kind === 'pitch'
      ? findOtherMoment(run, phrase.steadySteps, pair)
      : undefined;
  if (!late) {
    return run;
  }
  const { kind, distance } = weighMiss(late);
  return {
    ...run,
    ...late,
    kind,
    distance: Math.min(run.distance, distance),
  };
};

export const listLateRuns = (
  misses: readonly NoteMiss[],
  phrase: LaidPhrase,
  pair: PitchPair,
): MissRun[] => {
  const { stepSeconds } = pair;
  return listRuns(misses, stepSeconds, (run) =>
    tellLate(run, phrase, pair),
  ).filter((run) => run.kind === 'time' && isPlace(run, stepSeconds));
};
