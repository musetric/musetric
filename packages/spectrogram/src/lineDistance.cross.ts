import { type SpectrogramComparison } from './config.cross.js';

const apartWeight = 2;

export type TimePrice = {
  centsPerSecond: number;
  reachSeconds: number;
  apartWeight: number;
};

export const getTimePrice = (comparison: SpectrogramComparison): TimePrice => {
  const { matchThresholdCents, matchThresholdSeconds, missThresholdCents } =
    comparison;
  const centsPerSecond = matchThresholdCents / matchThresholdSeconds;
  return {
    centsPerSecond,
    reachSeconds: missThresholdCents / centsPerSecond,
    apartWeight,
  };
};

export type ComparedLines = {
  stepSeconds: number;
  reference: Float32Array;
  target: Float32Array;
};

export type MeasureLineDistance = (step: number) => number;

export const createLineDistance = (
  lines: ComparedLines,
  price: TimePrice,
): MeasureLineDistance => {
  const { stepSeconds, reference, target } = lines;
  const centsPerStep = price.centsPerSecond * stepSeconds;
  const reachSteps = Math.round(price.reachSeconds / stepSeconds);

  const findNearest = (
    line: Float32Array,
    cents: number,
    from: number,
    turn: 1 | -1,
  ): number => {
    let last = line[from];
    let least = Math.abs(last - cents);
    for (let count = 1; count <= reachSteps; count += 1) {
      const passed = (count - 1) * centsPerStep;
      if (passed >= least) {
        break;
      }
      const next = line[from + turn * count];
      if (next) {
        const apart = price.apartWeight * Math.abs(next - cents);
        least = Math.min(least, passed + centsPerStep + apart);
      }
      if (next && last && (last - cents) * (next - cents) < 0) {
        const share = (cents - last) / (next - last);
        least = Math.min(least, passed + centsPerStep * share);
      }
      last = next;
    }
    return least;
  };

  return (step) => {
    const led = reference[step];
    const sung = target[step];
    const late = Math.max(
      findNearest(reference, sung, step, -1),
      findNearest(target, led, step, 1),
    );
    const early = Math.max(
      findNearest(reference, sung, step, 1),
      findNearest(target, led, step, -1),
    );
    return Math.min(late, early);
  };
};
