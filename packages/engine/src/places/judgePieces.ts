import { pitchStepSeconds } from '@musetric/spectrogram';
import { type Store } from '../common/store.js';
import { type EngineStoreState } from '../ownState.js';
import { type EngineProject } from '../project/index.js';
import { type EngineSpectrogram } from '../spectrogram/index.js';
import { type SongSpan } from './coverage.es.js';
import { type Pieces } from './heardPieces.js';
import { judgeInWorker } from './judgeInWorker.js';
import { type JudgedVoice } from './judgeVoice.cross.js';
import { type Place } from './place.js';
import { addPiece, type PieceSong } from './placePiece.js';
import { toPlaceRow } from './placeRow.js';

export type SungSong = PieceSong & {
  phrases: readonly SongSpan[];
};

export type JudgedRow = {
  places: Place[];
  judgedSeconds: number;
};

export type Judgement = {
  voice: JudgedVoice;
  row?: JudgedRow;
};

export type JudgeOptions = {
  store: Store<EngineStoreState>;
  spectrogram: Pick<EngineSpectrogram, 'readRecordingPitch' | 'listenToSinger'>;
  getProject: () => Pick<EngineProject, 'readLeadLevel'>;
};

export type JudgedPieces = {
  song: SungSong;
  pieces: Pieces;
  kept: boolean;
  isLate: () => boolean;
};

export const judgePieces = async (
  options: JudgeOptions,
  judged: JudgedPieces,
): Promise<Judgement | undefined> => {
  const { store, spectrogram, getProject } = options;
  const { song, pieces, kept, isLate } = judged;
  if (pieces.length === 0) {
    return {
      voice: { stretches: [], arrows: [] },
      row: { places: [], judgedSeconds: 0 },
    };
  }
  const recording = await spectrogram.readRecordingPitch();
  if (!recording || isLate()) {
    return undefined;
  }
  const { places, judgedSeconds, voice } = await judgeInWorker({
    ...song,
    stepSeconds: pitchStepSeconds,
    recording,
    pieces,
  });
  if (!kept || isLate()) {
    return { voice };
  }
  const { duration } = store.get();
  const { readLeadLevel } = getProject();
  const withPieces = await Promise.all(
    places.map(async (place) =>
      addPiece(place, { song, duration, readLeadLevel }),
    ),
  );
  return { voice, row: { places: toPlaceRow(withPieces), judgedSeconds } };
};
