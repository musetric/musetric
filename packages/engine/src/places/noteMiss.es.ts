import { type Miss } from './distance.es.js';
import { findNoteLateness, type LaidPhrase } from './lateness.es.js';
import { getHeldSpan, isLongEnough } from './notes.es.js';
import {
  leastSungShare,
  median,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

export type NoteMiss = StepSpan & Miss;

export const findNoteMiss = (
  note: StepSpan,
  phrase: LaidPhrase,
  pair: PitchPair,
): NoteMiss | undefined => {
  const { stepSeconds } = pair;
  if (!isLongEnough(note, stepSeconds)) {
    return undefined;
  }
  const lateSteps = findNoteLateness(note, phrase, pair);
  const held = getHeldSpan(note, stepSeconds);
  const differences: number[] = [];
  for (let step = held.from; step < held.to; step += 1) {
    const cents = readDifference(pair, step, phrase.steadySteps + lateSteps);
    if (cents !== undefined) {
      differences.push(cents);
    }
  }
  return differences.length < (held.to - held.from) * leastSungShare
    ? undefined
    : {
        ...note,
        cents: median(differences),
        lateSeconds: lateSteps * stepSeconds,
      };
};
