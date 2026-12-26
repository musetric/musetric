import { drawArrow, type NoteArrow } from './arrows.es.js';
import { listVoiceStretches, type VoiceStretch } from './closeness.cross.js';
import { type SongSpan } from './coverage.es.js';
import { splitNotes } from './notes.es.js';
import {
  findPlaces,
  type JudgedSinging,
  type PlacesInput,
} from './places.es.js';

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
  const singing = findPlaces(input);
  const notes = splitNotes(lead, stepSeconds);
  const missed = singing.places.flatMap((place) => {
    const miss = {
      ...place,
      from: Math.round(place.start / stepSeconds),
      to: Math.round(place.end / stepSeconds),
    };
    const arrow = drawArrow(miss, { pair: input, notes, words });
    return arrow ? [{ miss, arrow }] : [];
  });
  return {
    ...singing,
    voice: {
      stretches: listVoiceStretches(
        input,
        { from: 0, to: lead.length },
        missed.map((found) => found.miss),
      ),
      arrows: missed.map((found) => found.arrow),
    },
  };
};
