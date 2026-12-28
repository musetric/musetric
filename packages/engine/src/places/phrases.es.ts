import { getCommonSeconds, type SongSpan } from './coverage.es.js';
import {
  findLateness,
  findSteadyLateness,
  type LaidPhrase,
  type LinePart,
} from './lateness.es.js';
import {
  findSungOctave,
  leastSungShare,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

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

const toSteps = (span: SongSpan, pair: PitchPair): StepSpan => ({
  from: Math.round(span.start / pair.stepSeconds),
  to: Math.round(span.end / pair.stepSeconds),
});

const countLed = (span: StepSpan, pair: PitchPair): number =>
  pair.lead.subarray(span.from, span.to).filter((cents) => cents > 0).length;

type TakenPhrase = LinePart & {
  index: number;
  takeId: string;
};

const takePhrases = (
  phrases: readonly SongSpan[],
  pieces: readonly RecordingPiece[],
  pair: PitchPair,
): TakenPhrase[] =>
  phrases.flatMap((phrase, index) => {
    const led = countLed(toSteps(phrase, pair), pair);
    return listParts(phrase, pieces)
      .map((part) => ({ takeId: part.takeId, ...toSteps(part, pair) }))
      .filter((span) => isSung(span, pair))
      .map((span) => ({ ...span, index, share: countLed(span, pair) / led }));
  });

const listDifferences = (phrase: LaidPhrase, pair: PitchPair): number[] => {
  const differences: number[] = [];
  for (let step = phrase.from; step < phrase.to; step += 1) {
    const cents = readDifference(pair, step, phrase.steadySteps);
    if (cents !== undefined) {
      differences.push(cents);
    }
  }
  return differences;
};

export type SungPhrase = TakenPhrase &
  LaidPhrase & {
    octaveCents: number;
  };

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
    const lines = own.map((phrase) =>
      listDifferences({ ...phrase, steadySteps }, pair),
    );
    const takeOctave = findSungOctave(lines.flat()) ?? 0;
    return own.map((phrase, index) => ({
      ...phrase,
      steadySteps,
      octaveCents: findSungOctave(lines[index]) ?? takeOctave,
    }));
  });
};
