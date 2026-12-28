import { type Miss } from './distance.es.js';
import { isNearMove, weighMoment } from './fit.es.js';
import { listMoves, noteReachSeconds } from './lateness.es.js';
import {
  findMiddle,
  foldOctave,
  leastSungShare,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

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
  const best = listMoves(noteReachSeconds, pair.stepSeconds)
    .filter((move) => !isNearMove(move, pair))
    .map((move) => {
      const differences = sung
        .map((step) => readDifference(pair, step - move, steadySteps + move))
        .filter((cents) => cents !== undefined);
      const same = differences.filter(
        (cents) => Math.abs(foldOctave(cents)) <= sameCents,
      );
      return { move, differences, share: same.length / differences.length };
    })
    .filter(
      (fit) =>
        fit.differences.length >= sung.length * leastShare &&
        fit.share >= leastShare,
    )
    .map((fit) => {
      const note = { from: span.from - fit.move, to: span.to - fit.move };
      return { ...fit, ...weighMoment(note, fit.move, steadySteps, pair) };
    })
    .toSorted((left, right) => left.misfit - right.misfit)
    .at(0);
  return best?.proven
    ? {
        cents: findMiddle(best.differences),
        lateSeconds: best.move * pair.stepSeconds,
      }
    : undefined;
};
