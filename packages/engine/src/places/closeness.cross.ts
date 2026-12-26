import { defaultSpectrogramConfig } from '@musetric/spectrogram';
import { type SongSpan } from './coverage.es.js';
import { type PitchPair, type StepSpan } from './pitch.es.js';

const { comparison } = defaultSpectrogramConfig;
const nearCents =
  (comparison.matchThresholdCents + comparison.closeThresholdCents) / 2;
const offCents =
  (comparison.closeThresholdCents + comparison.missThresholdCents) / 2;
const mostAloneShare = 0.5;
export const breathSeconds = 0.15;
const shortestSeconds = 0.3;

const measureWeights = (stepSeconds: number): number[] => {
  const back = Math.round(comparison.colorWindowLeftSeconds / stepSeconds);
  const ahead = Math.round(comparison.colorWindowRightSeconds / stepSeconds);
  const sigma = comparison.colorFalloffSigmaSeconds / stepSeconds;
  return Array.from({ length: back + 1 + ahead }, (_, index) =>
    Math.exp(-0.5 * ((index - back) / sigma) ** 2),
  );
};

export type VoiceCloseness = 'near' | 'off' | 'far';

type StepCloseness = VoiceCloseness | 'alone' | 'silent';

const judgeStep = (
  pair: PitchPair,
  step: number,
  weights: readonly number[],
): StepCloseness => {
  if (!pair.recording[step]) {
    return 'silent';
  }
  const first =
    step - Math.round(comparison.colorWindowLeftSeconds / pair.stepSeconds);
  let error = 0;
  let together = 0;
  let alone = 0;
  weights.forEach((weight, index) => {
    const sung = pair.recording[first + index];
    const lead = pair.lead[first + index];
    if (sung && lead) {
      error += weight * Math.abs(sung - lead);
      together += weight;
    } else if (sung) {
      alone += weight;
    }
  });
  if (alone > mostAloneShare * (alone + together)) {
    return 'alone';
  }
  const cents = error / together;
  if (cents <= nearCents) {
    return 'near';
  }
  return cents <= offCents ? 'off' : 'far';
};

type Stretch = StepSpan & { closeness: StepCloseness };

const joinEqual = (stretches: readonly Stretch[]): Stretch[] => {
  const joined: Stretch[] = [];
  for (const stretch of stretches) {
    const last = joined.at(-1);
    if (last?.closeness === stretch.closeness) {
      last.to = stretch.to;
    } else {
      joined.push({ ...stretch });
    }
  }
  return joined;
};

const getLength = (span: StepSpan): number => span.to - span.from;

const holdBreaths = (
  stretches: readonly Stretch[],
  breathSteps: number,
): Stretch[] => {
  const held = [...stretches];
  held.forEach((stretch, index) => {
    const isInside = index > 0 && index < held.length - 1;
    if (
      isInside &&
      stretch.closeness === 'silent' &&
      getLength(stretch) < breathSteps
    ) {
      const { closeness } = held[index - 1];
      held[index] = { ...stretch, closeness };
    }
  });
  return joinEqual(held);
};

const listSungBeside = (
  stretches: readonly Stretch[],
  index: number,
): Stretch[] =>
  [...stretches.slice(Math.max(0, index - 1), index), stretches.at(index + 1)]
    .filter((stretch) => stretch !== undefined)
    .filter((stretch) => stretch.closeness !== 'silent');

const absorbShort = (
  stretches: readonly Stretch[],
  shortestSteps: number,
): Stretch[] => {
  let left = [...stretches];
  const findShort = () =>
    left
      .map((stretch, index) => ({ ...stretch, index }))
      .filter(
        (stretch) =>
          stretch.closeness !== 'silent' &&
          getLength(stretch) < shortestSteps &&
          listSungBeside(left, stretch.index).length > 0,
      )
      .toSorted((a, b) => getLength(a) - getLength(b))
      .at(0);
  let short = findShort();
  while (short) {
    const { index, ...stretch } = short;
    const [longer] = listSungBeside(left, index).toSorted(
      (a, b) => getLength(b) - getLength(a),
    );
    const { closeness } = longer;
    left = joinEqual(left.with(index, { ...stretch, closeness }));
    short = findShort();
  }
  return left;
};

const listStretches = (
  span: StepSpan,
  stepSeconds: number,
  readCloseness: (step: number) => StepCloseness,
): Stretch[] => {
  const stretches: Stretch[] = [];
  for (let { from: step } = span; step < span.to; step += 1) {
    const closeness = readCloseness(step);
    const last = stretches.at(-1);
    if (last?.closeness === closeness) {
      last.to = step + 1;
    } else {
      stretches.push({ from: step, to: step + 1, closeness });
    }
  }
  return absorbShort(
    holdBreaths(stretches, breathSeconds / stepSeconds),
    shortestSeconds / stepSeconds,
  );
};

export type VoiceStretch = SongSpan & { closeness: VoiceCloseness };

export const listVoiceStretches = (
  pair: PitchPair,
  span: StepSpan,
  missed: readonly StepSpan[],
): VoiceStretch[] => {
  const { stepSeconds } = pair;
  const weights = measureWeights(stepSeconds);
  const judged = listStretches(span, stepSeconds, (step) =>
    judgeStep(pair, step, weights),
  ).flatMap((stretch) =>
    Array.from({ length: getLength(stretch) }, () => stretch.closeness),
  );
  const isMissed = (step: number) =>
    missed.some((run) => step >= run.from && step < run.to);
  const readCloseness = (step: number): StepCloseness => {
    const closeness = judged[step - span.from];
    if (closeness === 'silent') {
      return closeness;
    }
    if (isMissed(step)) {
      return closeness === 'far' ? 'far' : 'off';
    }
    if (closeness === 'far') {
      return 'off';
    }
    return closeness === 'alone' ? 'silent' : closeness;
  };
  return listStretches(span, stepSeconds, readCloseness).flatMap((stretch) => {
    const { from, to, closeness } = stretch;
    return closeness === 'silent' || closeness === 'alone'
      ? []
      : [{ start: from * stepSeconds, end: to * stepSeconds, closeness }];
  });
};
