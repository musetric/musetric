import {
  createLineDistance,
  defaultSpectrogramConfig,
  getTimePrice,
} from '@musetric/spectrogram';
import { type PitchPair, type StepSpan } from './pitch.es.js';

const { comparison } = defaultSpectrogramConfig;
const timePrice = getTimePrice(comparison);
const nearCents =
  (comparison.matchThresholdCents + comparison.closeThresholdCents) / 2;
const offCents =
  (comparison.closeThresholdCents + comparison.missThresholdCents) / 2;
const mostAloneShare = 0.5;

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

const tellCloseness = (cents: number): VoiceCloseness => {
  if (cents <= nearCents) {
    return 'near';
  }
  return cents <= offCents ? 'off' : 'far';
};

export type StepCloseness = VoiceCloseness | 'alone' | 'silent';

export type SeenStep = {
  closeness: StepCloseness;
  cents: number;
};

export const listSeenSteps = (pair: PitchPair, span: StepSpan): SeenStep[] => {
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
  return Array.from({ length: span.to - span.from }, (_, start) => {
    if (!recording[span.from + start]) {
      return { closeness: 'silent', cents: 0 };
    }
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
      return { closeness: 'alone', cents: 0 };
    }
    const cents = error / together;
    return { closeness: tellCloseness(cents), cents };
  });
};
