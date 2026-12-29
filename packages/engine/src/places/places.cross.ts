import {
  countSungSeconds,
  leastTimedSeconds,
  type SongSpan,
} from './coverage.es.js';
import { type Miss } from './distance.es.js';
import { listLateRuns } from './lateRuns.es.js';
import { listMisses, type SeenMiss } from './misses.cross.js';
import { findNoteMiss } from './noteMiss.es.js';
import { splitNotes } from './notes.es.js';
import {
  listSungPhrases,
  type RecordingPiece,
  type SungPhrase,
} from './phrases.es.js';
import {
  type CentsSpan,
  measureHeight,
  median,
  type PitchPair,
  type StepSpan,
} from './pitch.es.js';
import { isPlace, type MissKind, type MissRun, weighRun } from './runs.es.js';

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
  weight: weighRun(run, pair.stepSeconds),
});

const sortWorstFirst = (places: readonly FoundPlace[]): FoundPlace[] =>
  places.toSorted((left, right) => right.weight - left.weight);

const toRun = (miss: SeenMiss, phrase: SungPhrase): MissRun => {
  if (miss.late) {
    return miss.late;
  }
  const steps = miss.patches.flatMap((patch) => patch.steps);
  return {
    from: miss.from - phrase.steadySteps,
    to: miss.to - phrase.steadySteps,
    kind: 'pitch',
    sungSteps: steps.length,
    cents: median(steps.map((step) => step.off)),
    lateSeconds: 0,
    distance:
      steps.reduce((sum, step) => sum + step.distance, 0) / steps.length,
  };
};

export type JudgedSinging = {
  places: FoundPlace[];
  judgedSeconds: number;
};

type SeenSinging = JudgedSinging & { misses: SeenMiss[] };

type JudgePhraseOptions = {
  notes: readonly StepSpan[];
  timed: boolean;
  pair: PitchPair;
};

const judgePhrase = (
  phrase: SungPhrase,
  options: JudgePhraseOptions,
): SeenSinging => {
  const { notes, timed, pair } = options;
  const { stepSeconds } = pair;
  const judged = notes
    .filter((note) => {
      const middle = (note.from + note.to) / 2;
      return middle >= phrase.from && middle < phrase.to;
    })
    .map((note) => findNoteMiss(note, phrase, pair))
    .filter((miss) => miss !== undefined);
  const misses = listMisses(
    phrase,
    listLateRuns(judged, phrase, pair),
    pair,
  ).filter((miss) => timed || !miss.late);
  const judgedSteps = judged.reduce(
    (sum, note) => sum + note.to - note.from,
    0,
  );
  return {
    misses,
    places: misses
      .map((miss) => toRun(miss, phrase))
      .filter((run) => isPlace(run, stepSeconds))
      .map((run) => toPlace(run, phrase.index, pair)),
    judgedSeconds: judgedSteps * stepSeconds,
  };
};

export type PlacesInput = PitchPair & {
  phrases: readonly SongSpan[];
  pieces: readonly RecordingPiece[];
};

export const findPlaces = (input: PlacesInput): SeenSinging => {
  const { phrases, pieces, lead, stepSeconds } = input;
  const timed = countSungSeconds(phrases, pieces) >= leastTimedSeconds;
  const notes = splitNotes(lead, stepSeconds);
  const judged = listSungPhrases(phrases, pieces, input).map((phrase) =>
    judgePhrase(phrase, { notes, timed, pair: input }),
  );
  return {
    misses: judged.flatMap((phrase) => phrase.misses),
    places: sortWorstFirst(judged.flatMap((phrase) => phrase.places)),
    judgedSeconds: judged.reduce(
      (sum, phrase) => sum + phrase.judgedSeconds,
      0,
    ),
  };
};
