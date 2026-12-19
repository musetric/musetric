const stepMicros = 10;

export const toMs = (micros: number) => (micros / 1000).toFixed(2);

export type CallbackTimes = readonly (readonly [number, number])[];

export type CallbackStep = {
  from: number;
  count: number;
};

export const countSince = (
  first: CallbackTimes,
  last: CallbackTimes,
): CallbackStep[] => {
  const before = new Map(first);
  return last
    .map((pair) => ({
      from: pair[0],
      count: pair[1] - (before.get(pair[0]) ?? 0),
    }))
    .filter((step) => step.count > 0);
};

export const countAll = (steps: readonly CallbackStep[]) =>
  steps.reduce((sum, step) => sum + step.count, 0);

export const readPercentile = (
  steps: readonly CallbackStep[],
  percentile: number,
) => {
  const total = countAll(steps);
  let passed = 0;
  for (const step of steps) {
    passed += step.count;
    if (passed >= (total * percentile) / 100) {
      return step.from + stepMicros;
    }
  }
  return Number.NaN;
};
