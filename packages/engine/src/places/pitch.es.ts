const octaveCents = 1200;

export const leastSungShare = 0.5;
export const nearOctaveCents = 250;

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
  return lead && recording ? recording - lead : undefined;
};

export const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = sorted.length / 2;
  return (sorted[Math.ceil(middle) - 1] + sorted[Math.floor(middle)]) / 2;
};

export const foldBeside = (cents: number, middle: number): number =>
  middle + foldOctave(cents - middle);

export const findMiddle = (differences: readonly number[]): number => {
  const near = median(differences.map(foldOctave));
  return foldOctave(
    median(differences.map((cents) => foldBeside(cents, near))),
  );
};

export const findSungOctave = (
  differences: readonly number[],
): number | undefined => {
  const cents = median(differences);
  const aside = foldOctave(cents);
  return Math.abs(aside) <= nearOctaveCents ? cents - aside : undefined;
};

export const measureOff = (differences: readonly number[]): number => {
  const middle = findMiddle(differences);
  const side = Math.sign(median(differences));
  return Math.abs(middle) > nearOctaveCents && Math.sign(middle) !== side
    ? middle + side * octaveCents
    : middle;
};
