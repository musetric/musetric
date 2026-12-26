import { farthestDistance, measureDistance, unitCents } from './distance.es.js';
import {
  leastSungShare,
  median,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

const gridSeconds = 0.02;
const steadyReachSeconds = 0.4;
const steadyFarCents = 200;
const steadyGain = 0.99;
export const noteReachSeconds = 0.5;
const aroundSeconds = 0.8;
const silenceDistance = 1;
const movePrice = 0.2;

export const listMoves = (
  reachSeconds: number,
  stepSeconds: number,
): number[] => {
  const grid = Math.round(gridSeconds / stepSeconds);
  const count = Math.round(reachSeconds / gridSeconds);
  return Array.from({ length: 2 * count + 1 }, (_, index) =>
    index % 2 ? ((index + 1) / 2) * grid : (-index / 2) * grid,
  );
};

const listSungSteps = (span: StepSpan, pair: PitchPair): number[] => {
  const grid = Math.round(gridSeconds / pair.stepSeconds);
  const steps: number[] = [];
  for (let step = span.from; step < span.to; step += grid) {
    if (pair.lead[step]) {
      steps.push(step);
    }
  }
  return steps;
};

const measureMoved = (
  steps: readonly number[],
  move: number,
  pair: PitchPair,
): number => {
  const sum = steps.reduce((total, step) => {
    const cents = readDifference(pair, step, move);
    return (
      total +
      (cents === undefined
        ? unitCents
        : Math.min(steadyFarCents, Math.abs(cents)))
    );
  }, 0);
  return sum / steps.length;
};

export const findLateness = (
  phrases: readonly StepSpan[],
  moves: readonly number[],
  pair: PitchPair,
): number => {
  const sung = phrases
    .map((phrase) => listSungSteps(phrase, pair))
    .filter((steps) => steps.length > 0);
  let least = Infinity;
  let [found] = moves;
  for (const move of moves) {
    const sum = sung.reduce(
      (total, steps) => total + measureMoved(steps, move, pair),
      0,
    );
    if (sum < least * steadyGain) {
      least = sum;
      found = move;
    }
  }
  return found;
};

export const findSteadyLateness = (
  phrases: readonly StepSpan[],
  pair: PitchPair,
): number =>
  findLateness(phrases, listMoves(steadyReachSeconds, pair.stepSeconds), pair);

export type LaidPhrase = StepSpan & {
  steadySteps: number;
};

export const findNoteLateness = (
  note: StepSpan,
  phrase: LaidPhrase,
  pair: PitchPair,
): number => {
  const around = Math.round(aroundSeconds / pair.stepSeconds);
  const steps = listSungSteps(
    {
      from: Math.max(phrase.from, note.from - around),
      to: Math.min(phrase.to, note.to + around),
    },
    pair,
  );
  let least = Infinity;
  let found = 0;
  for (const move of listMoves(noteReachSeconds, pair.stepSeconds)) {
    const lateSeconds = Math.abs(move) * pair.stepSeconds;
    if (movePrice * measureDistance({ cents: 0, lateSeconds }) >= least) {
      break;
    }
    const differences = steps
      .map((step) => readDifference(pair, step, phrase.steadySteps + move))
      .filter((cents) => cents !== undefined);
    if (differences.length < steps.length * leastSungShare) {
      continue;
    }
    const cents = median(differences);
    const left = differences.reduce(
      (sum, value) =>
        sum + Math.min(farthestDistance, Math.abs(value - cents) / unitCents),
      (steps.length - differences.length) * silenceDistance,
    );
    const cost =
      left / steps.length + movePrice * measureDistance({ cents, lateSeconds });
    if (cost < least) {
      least = cost;
      found = move;
    }
  }
  return found;
};
