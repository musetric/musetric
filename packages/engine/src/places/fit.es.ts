import { farthestDistance, nearDistance, unitCents } from './distance.es.js';
import {
  findMiddle,
  foldOctave,
  type PitchPair,
  type StepSpan,
} from './pitch.es.js';

const leastMoveSeconds = 0.08;
const silenceDistance = 1;
const provenShare = 0.7;

export type Fit = {
  cents: number;
  misfit: number;
};

export const measureFit = (
  differences: readonly number[],
  lost: number,
): Fit => {
  const cents = differences.length > 0 ? findMiddle(differences) : 0;
  const sum = differences.reduce(
    (total, value) =>
      total +
      Math.min(
        farthestDistance,
        Math.abs(foldOctave(value - cents)) / unitCents,
      ),
    lost * silenceDistance,
  );
  return { cents, misfit: sum / Math.max(1, differences.length + lost) };
};

export const isNearMove = (move: number, pair: PitchPair): boolean =>
  Math.abs(move) < Math.round(leastMoveSeconds / pair.stepSeconds);

const measureMisfit = (
  span: StepSpan,
  leadSteps: number,
  sungSteps: number,
  pair: PitchPair,
): number => {
  const differences: number[] = [];
  let lost = 0;
  for (let step = span.from; step < span.to; step += 1) {
    const lead = pair.lead[step + leadSteps];
    const sung = pair.recording[step + sungSteps];
    if (lead && sung) {
      differences.push(sung - lead);
    } else if (lead || sung) {
      lost += 1;
    }
  }
  return measureFit(differences, lost).misfit;
};

export type Moment = {
  misfit: number;
  proven: boolean;
};

export const weighMoment = (
  note: StepSpan,
  move: number,
  steadySteps: number,
  pair: PitchPair,
): Moment => {
  const movedSteps = steadySteps + move;
  const misfit = measureMisfit(note, 0, movedSteps, pair);
  const noteInTime = measureMisfit(note, 0, steadySteps, pair);
  const voiceInTime = measureMisfit(note, move, movedSteps, pair);
  return {
    misfit,
    proven:
      misfit < nearDistance &&
      misfit <= provenShare * Math.min(noteInTime, voiceInTime),
  };
};
