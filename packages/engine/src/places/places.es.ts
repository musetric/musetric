import {
  countSungSeconds,
  leastSungSeconds,
  type SongSpan,
} from './coverage.es.js';
import { type Miss } from './distance.es.js';
import { findNoteMiss } from './noteMiss.es.js';
import { splitNotes } from './notes.es.js';
import { findOtherMoment } from './otherMoment.es.js';
import {
  listSungPhrases,
  type RecordingPiece,
  type SungPhrase,
} from './phrases.es.js';
import {
  type CentsSpan,
  measureHeight,
  type PitchPair,
  type StepSpan,
} from './pitch.es.js';
import { listRuns, type MissKind, type MissRun, weighMiss } from './runs.es.js';

const mostPlaces = 3;
const leastPlaceSeconds = 0.3;
const longestPlaceSeconds = 1.5;
const leastWeight = 0.8;

export type FoundPlace = SongSpan &
  Miss &
  CentsSpan & {
    phraseIndex: number;
    kind: MissKind;
    weight: number;
  };

const toPlace = (
  run: MissRun,
  phraseIndex: number,
  pair: PitchPair,
): FoundPlace => ({
  ...measureHeight(run, pair),
  phraseIndex,
  kind: run.kind,
  start: run.from * pair.stepSeconds,
  end: run.to * pair.stepSeconds,
  cents: run.cents,
  lateSeconds: run.lateSeconds,
  weight:
    run.distance *
    Math.min(run.sungSteps * pair.stepSeconds, longestPlaceSeconds),
});

const sortWorstFirst = (places: readonly FoundPlace[]): FoundPlace[] =>
  places.toSorted((left, right) => right.weight - left.weight);

const tellLate = (
  run: MissRun,
  phrase: SungPhrase,
  pair: PitchPair,
): MissRun => {
  const late =
    run.kind === 'pitch'
      ? findOtherMoment(run, phrase.steadySteps, pair)
      : undefined;
  if (!late) {
    return run;
  }
  const { kind, distance } = weighMiss(late);
  return {
    ...run,
    ...late,
    kind,
    distance: Math.min(run.distance, distance),
  };
};

const findPhrasePlaces = (
  phrase: SungPhrase,
  notes: readonly StepSpan[],
  pair: PitchPair,
): FoundPlace[] => {
  const { stepSeconds } = pair;
  const misses = notes
    .filter((note) => {
      const middle = (note.from + note.to) / 2;
      return middle >= phrase.from && middle < phrase.to;
    })
    .map((note) => findNoteMiss(note, phrase, pair))
    .filter((miss) => miss !== undefined);
  return listRuns(misses, stepSeconds)
    .map((run) => tellLate(run, phrase, pair))
    .filter((run) => run.sungSteps * stepSeconds >= leastPlaceSeconds)
    .map((run) => toPlace(run, phrase.index, pair))
    .filter((place) => place.weight >= leastWeight);
};

export type PlacesInput = PitchPair & {
  phrases: readonly SongSpan[];
  pieces: readonly RecordingPiece[];
};

export const findPlaces = (input: PlacesInput): FoundPlace[] => {
  const { phrases, pieces } = input;
  if (countSungSeconds(phrases, pieces) < leastSungSeconds) {
    return [];
  }
  const notes = splitNotes(input.lead, input.stepSeconds);
  const worst = sortWorstFirst(
    listSungPhrases(phrases, pieces, input).flatMap((phrase) =>
      findPhrasePlaces(phrase, notes, input),
    ),
  );
  return worst
    .filter(
      (place, index) =>
        worst.findIndex((other) => other.phraseIndex === place.phraseIndex) ===
        index,
    )
    .slice(0, mostPlaces);
};
