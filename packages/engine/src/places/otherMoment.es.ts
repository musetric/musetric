import { type Miss } from './distance.es.js';
import { listMoves, noteReachSeconds } from './lateness.es.js';
import {
  leastSungShare,
  median,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

const leastMoveSeconds = 0.08;
const sameCents = 40;
const leastShare = 0.7;

export const findOtherMoment = (
  span: StepSpan,
  steadySteps: number,
  pair: PitchPair,
): Miss | undefined => {
  const led: number[] = [];
  for (let step = span.from; step < span.to; step += 1) {
    if (pair.lead[step]) {
      led.push(step);
    }
  }
  const sung = led.filter((step) => pair.recording[step + steadySteps]);
  if (sung.length < led.length * leastSungShare) {
    return undefined;
  }
  const least = leastMoveSeconds / pair.stepSeconds;
  const best = listMoves(noteReachSeconds, pair.stepSeconds)
    .filter((move) => Math.abs(move) >= least)
    .map((move) => {
      const differences = sung
        .map((step) => readDifference(pair, step - move, steadySteps + move))
        .filter((cents) => cents !== undefined);
      const same = differences.filter((cents) => Math.abs(cents) <= sameCents);
      return { move, differences, share: same.length / differences.length };
    })
    .filter(
      (fit) =>
        fit.differences.length >= sung.length * leastShare &&
        fit.share >= leastShare,
    )
    .toSorted((left, right) => right.share - left.share)
    .at(0);
  return (
    best && {
      cents: median(best.differences),
      lateSeconds: best.move * pair.stepSeconds,
    }
  );
};
