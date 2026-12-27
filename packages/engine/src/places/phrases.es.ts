import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import {
  findLateness,
  findSteadyLateness,
  type LaidPhrase,
} from './lateness.es.js';
import { leastSungShare, type PitchPair, type StepSpan } from './pitch.es.js';

const leastSteadyPhrases = 3;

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

export type HeardPiece = RecordingPiece & {
  transpose: number;
};

const listParts = (
  phrase: SongSpan,
  pieces: readonly RecordingPiece[],
): RecordingPiece[] => {
  const parts: RecordingPiece[] = [];
  for (const piece of pieces.toSorted(
    (left, right) => left.start - right.start,
  )) {
    const last = parts.at(-1);
    if (getCommonSeconds(phrase, piece) === 0) {
      continue;
    }
    if (last?.takeId === piece.takeId) {
      last.end = Math.min(phrase.end, piece.end);
    } else {
      parts.push({
        takeId: piece.takeId,
        start: Math.max(phrase.start, piece.start),
        end: Math.min(phrase.end, piece.end),
      });
    }
  }
  return parts;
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
  phrases.flatMap((phrase, index) =>
    listParts(phrase, pieces)
      .map((part) => ({
        index,
        takeId: part.takeId,
        from: Math.round(part.start / pair.stepSeconds),
        to: Math.round(part.end / pair.stepSeconds),
      }))
      .filter((part) => isSung(part, pair)),
  );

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
    const sungCount = new Set(own.map((phrase) => phrase.index)).size;
    const steadySteps =
      sungCount >= leastSteadyPhrases
        ? findSteadyLateness(own, pair)
        : findLateness(own, [common, 0], pair);
    return own.map((phrase) => ({ ...phrase, steadySteps }));
  });
};
