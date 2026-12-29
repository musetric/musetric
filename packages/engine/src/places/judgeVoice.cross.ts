import { drawArrows, type NoteArrow } from './arrows.cross.js';
import { listVoiceStretches, type VoiceStretch } from './closeness.cross.js';
import { type SongSpan } from './coverage.es.js';
import { splitNotes } from './notes.es.js';
import {
  findPlaces,
  type JudgedSinging,
  type PlacesInput,
} from './places.cross.js';

export type JudgedVoice = {
  stretches: VoiceStretch[];
  arrows: NoteArrow[];
};

export type VoiceInput = PlacesInput & {
  words: readonly SongSpan[];
};

export type FoundVoice = JudgedSinging & {
  voice: JudgedVoice;
};

export const judgeVoice = (input: VoiceInput): FoundVoice => {
  const { stepSeconds, lead, words } = input;
  const { misses, ...singing } = findPlaces(input);
  const notes = splitNotes(lead, stepSeconds);
  return {
    ...singing,
    voice: {
      stretches: listVoiceStretches(
        input,
        { from: 0, to: lead.length },
        misses,
      ),
      arrows: misses.flatMap((miss, index) =>
        drawArrows(miss, index, { pair: input, notes, words }),
      ),
    },
  };
};
