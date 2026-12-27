import {
  createLineDistance,
  defaultSpectrogramConfig,
  getTimePrice,
} from '@musetric/spectrogram';
import { type SongSpan } from './coverage.es.js';
import { type PitchPair, type StepSpan } from './pitch.es.js';

const { comparison } = defaultSpectrogramConfig;
const timePrice = getTimePrice(comparison);
const nearCents =
  (comparison.matchThresholdCents + comparison.closeThresholdCents) / 2;
const offCents =
  (comparison.closeThresholdCents + comparison.missThresholdCents) / 2;
const mostAloneShare = 0.5;
export const breathSeconds = 0.15;
const shortestSeconds = 0.3;

const countStepsBack = (stepSeconds: number): number =>
  Math.round(comparison.colorWindowLeftSeconds / stepSeconds);

const measureWeights = (stepSeconds: number): number[] => {
  const back = countStepsBack(stepSeconds);
  const ahead = Math.round(comparison.colorWindowRightSeconds / stepSeconds);
  const sigma = comparison.colorFalloffSigmaSeconds / stepSeconds;
  return Array.from({ length: back + 1 + ahead }, (_, index) =>
    Math.exp(-0.5 * ((index - back) / sigma) ** 2),
  );
};

export type VoiceCloseness = 'near' | 'off' | 'far';

type StepCloseness = VoiceCloseness | 'alone' | 'silent';

const createStepJudge = (
  pair: PitchPair,
  span: StepSpan,
): ((step: number) => StepCloseness) => {
  const { stepSeconds, lead, recording } = pair;
  const weights = measureWeights(stepSeconds);
  const first = span.from - countStepsBack(stepSeconds);
  const measureDistance = createLineDistance(
    { stepSeconds, reference: lead, target: recording },
    timePrice,
  );
  const distances = Float32Array.from(
    { length: span.to - span.from + weights.length - 1 },
    (_, index) => {
      const step = first + index;
      return lead[step] && recording[step] ? measureDistance(step) : 0;
    },
  );
  return (step) => {
    if (!recording[step]) {
      return 'silent';
    }
    const start = step - span.from;
    let error = 0;
    let together = 0;
    let alone = 0;
    weights.forEach((weight, index) => {
      const near = first + start + index;
      if (recording[near] && lead[near]) {
        error += weight * distances[start + index];
        together += weight;
      } else if (recording[near]) {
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
  const judged = listStretches(
    span,
    stepSeconds,
    createStepJudge(pair, span),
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
