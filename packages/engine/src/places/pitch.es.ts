const octaveCents = 1200;

export const leastSungShare = 0.5;

export const foldOctave = (cents: number): number =>
  cents - octaveCents * Math.round(cents / octaveCents);

export type StepSpan = {
  from: number;
  to: number;
};

export type PitchPair = {
  stepSeconds: number;
  lead: Float32Array;
  recording: Float32Array;
};

export type CentsSpan = {
  lowCents: number;
  highCents: number;
};

export const measureHeight = (span: StepSpan, pair: PitchPair): CentsSpan => {
  const height = { lowCents: Infinity, highCents: -Infinity };
  for (const line of [pair.lead, pair.recording]) {
    for (const cents of line.subarray(span.from, span.to)) {
      if (cents) {
        height.lowCents = Math.min(height.lowCents, cents);
        height.highCents = Math.max(height.highCents, cents);
      }
    }
  }
  return height;
};

export const readDifference = (
  pair: PitchPair,
  step: number,
  lateSteps: number,
): number | undefined => {
  const lead = pair.lead[step];
  const recording = pair.recording[step + lateSteps];
  return lead && recording ? foldOctave(recording - lead) : undefined;
};

export const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = sorted.length / 2;
  return (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2;
};
