import { type Miss } from './distance.es.js';
import { findNoteLateness, type LaidPhrase } from './lateness.es.js';
import {
  leastSungShare,
  median,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

const leastNoteSeconds = 0.15;
const edgeShare = 0.2;
const longestEdgeSeconds = 0.08;

export type NoteMiss = StepSpan & Miss;

export const findNoteMiss = (
  note: StepSpan,
  phrase: LaidPhrase,
  pair: PitchPair,
): NoteMiss | undefined => {
  const { stepSeconds } = pair;
  const seconds = (note.to - note.from) * stepSeconds;
  if (seconds < leastNoteSeconds) {
    return undefined;
  }
  const lateSteps = findNoteLateness(note, phrase, pair);
  const edge = Math.round(
    Math.min(longestEdgeSeconds, seconds * edgeShare) / stepSeconds,
  );
  const differences: number[] = [];
  for (let step = note.from + edge; step < note.to - edge; step += 1) {
    const cents = readDifference(pair, step, phrase.steadySteps + lateSteps);
    if (cents !== undefined) {
      differences.push(cents);
    }
  }
  const heldSteps = note.to - note.from - 2 * edge;
  return differences.length < heldSteps * leastSungShare
    ? undefined
    : {
        ...note,
        cents: median(differences),
        lateSeconds: lateSteps * stepSeconds,
      };
};
