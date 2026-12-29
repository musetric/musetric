import { pitchStepSeconds } from '@musetric/spectrogram';
import { type EngineProject } from '../project/index.js';
import { type SongSpan } from './coverage.es.js';
import { findPiece, getPieceStretch } from './piece.es.js';
import { type Place } from './place.js';
import { type FoundPlace } from './places.cross.js';

export type PieceSong = {
  lead: Float32Array;
  words: readonly SongSpan[];
};

export type AddPieceOptions = {
  song: PieceSong;
  duration: number;
  readLeadLevel: EngineProject['readLeadLevel'];
};

export const addPiece = async (
  place: FoundPlace,
  options: AddPieceOptions,
): Promise<Place> => {
  const { song, duration, readLeadLevel } = options;
  const stretch = getPieceStretch(place, duration);
  const piece = findPiece(place, {
    ...stretch,
    duration,
    stepSeconds: pitchStepSeconds,
    pitch: song.lead.subarray(
      Math.round(stretch.start / pitchStepSeconds),
      Math.round(stretch.end / pitchStepSeconds),
    ),
    level: await readLeadLevel(stretch, pitchStepSeconds),
    words: song.words,
  });
  return { ...place, piece };
};
