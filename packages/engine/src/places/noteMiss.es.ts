import { type Miss } from './distance.es.js';
import { findNoteLateness } from './lateness.es.js';
import { getHeldSpan, isLongEnough } from './notes.es.js';
import { type SungPhrase } from './phrases.es.js';
import {
  leastSungShare,
  measureOff,
  type PitchPair,
  readDifference,
  type StepSpan,
} from './pitch.es.js';

export type NoteMiss = StepSpan & Miss;

export const findNoteMiss = (
  note: StepSpan,
  phrase: SungPhrase,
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
      differences.push(cents - phrase.octaveCents);
    }
  }
  return differences.length < (held.to - held.from) * leastSungShare
    ? undefined
    : {
        ...note,
        cents: measureOff(differences),
        lateSeconds: lateSteps * stepSeconds,
      };
};
