import { pitchStepSeconds } from '../pitchLine.js';

const leastSungSeconds = 0.06;
const leastSungSteps = Math.round(leastSungSeconds / pitchStepSeconds);
const leapCents = 300;

export const keepSungRuns = (line: readonly number[]): number[] => {
  const goesOn = (step: number): boolean =>
    line[step - 1] > 0 &&
    line[step] > 0 &&
    Math.abs(line[step] - line[step - 1]) <= leapCents;

  const sung = new Array<number>(line.length).fill(0);
  let first = 0;
  for (let step = 1; step <= line.length; step += 1) {
    if (step < line.length && goesOn(step)) continue;
    if (step - first >= leastSungSteps) {
      for (let kept = first; kept < step; kept += 1) sung[kept] = line[kept];
    }
    first = step;
  }
  return sung;
};
