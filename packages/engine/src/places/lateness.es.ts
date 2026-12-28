import { measureDistance } from './distance.es.js';
import { isNearMove, measureFit, weighMoment } from './fit.es.js';
import {
  leastSungShare,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

const gridSeconds = 0.02;
const steadyReachSeconds = 0.4;
const steadyGain = 0.99;
export const noteReachSeconds = 0.5;
const aroundSeconds = 0.8;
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

const listMoved = (
  steps: readonly number[],
  lateSteps: number,
  pair: PitchPair,
): number[] =>
  steps
    .map((step) => readDifference(pair, step, lateSteps))
    .filter((cents) => cents !== undefined);

export type LinePart = StepSpan & {
  share: number;
};

export const findLateness = (
  parts: readonly LinePart[],
  moves: readonly number[],
  pair: PitchPair,
): number => {
  const sung = parts
    .map((part) => ({ share: part.share, steps: listSungSteps(part, pair) }))
    .filter((part) => part.steps.length > 0);
  let least = Infinity;
  let [found] = moves;
  for (const move of moves) {
    const sum = sung.reduce((total, part) => {
      const { share, steps } = part;
      const moved = listMoved(steps, move, pair);
      const { misfit } = measureFit(moved, steps.length - moved.length);
      return total + share * misfit;
    }, 0);
    if (sum < least * steadyGain) {
      least = sum;
      found = move;
    }
  }
  return found;
};

export const findSteadyLateness = (
  parts: readonly LinePart[],
  pair: PitchPair,
): number =>
  findLateness(parts, listMoves(steadyReachSeconds, pair.stepSeconds), pair);

export type LaidPhrase = StepSpan & {
  steadySteps: number;
};

export const findNoteLateness = (
  note: StepSpan,
  phrase: LaidPhrase,
  pair: PitchPair,
): number => {
  const { steadySteps } = phrase;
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
  let near = 0;
  for (const move of listMoves(noteReachSeconds, pair.stepSeconds)) {
    const lateSeconds = Math.abs(move) * pair.stepSeconds;
    if (movePrice * measureDistance({ cents: 0, lateSeconds }) >= least) {
      break;
    }
    const moved = listMoved(steps, steadySteps + move, pair);
    if (moved.length < steps.length * leastSungShare) {
      continue;
    }
    const { cents, misfit } = measureFit(moved, steps.length - moved.length);
    const cost = misfit + movePrice * measureDistance({ cents, lateSeconds });
    if (cost < least) {
      least = cost;
      found = move;
      near = isNearMove(move, pair) ? move : near;
    }
  }
  return found === near || weighMoment(note, found, steadySteps, pair).proven
    ? found
    : near;
};
