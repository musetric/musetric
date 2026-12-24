import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import { findSteadyLateness, type LaidPhrase } from './lateness.es.js';
import { leastSungShare, type PitchPair, type StepSpan } from './pitch.es.js';

const leastSteadySeconds = 8;

const isSung = (span: StepSpan, pair: PitchPair): boolean => {
  let lead = 0;
  let both = 0;
  for (let step = span.from; step < span.to; step += 1) {
    if (pair.lead[step]) {
      lead += 1;
      both += pair.recording[step] ? 1 : 0;
    }
  }
  return lead > 0 && both >= lead * leastSungShare;
};

export type RecordingPiece = SongSpan & {
  takeId: string;
};

type TakenPhrase = StepSpan & {
  index: number;
  takeId: string;
};

const takePhrases = (
  phrases: readonly SongSpan[],
  pieces: readonly RecordingPiece[],
  pair: PitchPair,
): TakenPhrase[] =>
  phrases.flatMap((phrase, index) => {
    const span = {
      from: Math.round(phrase.start / pair.stepSeconds),
      to: Math.round(phrase.end / pair.stepSeconds),
    };
    const [piece] = pieces.toSorted(
      (left, right) =>
        getCommonSeconds(phrase, right) - getCommonSeconds(phrase, left),
    );
    return isSung(span, pair) ? [{ ...span, index, takeId: piece.takeId }] : [];
  });

export type SungPhrase = TakenPhrase & LaidPhrase;

export const listSungPhrases = (
  phrases: readonly SongSpan[],
  pieces: readonly RecordingPiece[],
  pair: PitchPair,
): SungPhrase[] => {
  const taken = takePhrases(phrases, pieces, pair);
  const common = findSteadyLateness(taken, pair);
  const takeIds = new Set(taken.map((phrase) => phrase.takeId));
  return [...takeIds].flatMap((takeId) => {
    const own = taken.filter((phrase) => phrase.takeId === takeId);
    const steps = own.reduce((sum, phrase) => sum + phrase.to - phrase.from, 0);
    const steadySteps =
      steps * pair.stepSeconds >= leastSteadySeconds
        ? findSteadyLateness(own, pair)
        : common;
    return own.map((phrase) => ({ ...phrase, steadySteps }));
  });
};
