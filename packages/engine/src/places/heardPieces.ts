import { type EngineStoreState } from '../ownState.js';
import { isRecording } from '../state.js';
import { type HeardPiece } from './phrases.es.js';

const isPictureAwaited = (state: EngineStoreState): boolean =>
  state.pictureOpen && state.statuses.spectrogram !== 'success';

const isPitchLost = (state: EngineStoreState): boolean =>
  state.statuses.spectrogram === 'lost' ||
  state.statuses.spectrogram === 'error';

export type Pieces = readonly HeardPiece[];

export const getPiecesAtRest = (state: EngineStoreState): Pieces | undefined =>
  isRecording(state) ||
  state.loopTryPhase !== undefined ||
  state.songAside !== undefined ||
  state.frameCount === undefined ||
  isPictureAwaited(state) ||
  isPitchLost(state)
    ? undefined
    : state.recordingPieces;

export const hasTryNotKept = (state: EngineStoreState): boolean => {
  const tryIds = [
    ...state.droppedTryIds,
    ...state.loopTries.map((loopTry) => loopTry.id),
  ];
  return (
    state.recordingPieces?.some((piece) => tryIds.includes(piece.takeId)) ===
    true
  );
};

export const hasNewTake = (pieces: Pieces, before: Pieces): boolean =>
  pieces.some((piece) => before.every((old) => old.takeId !== piece.takeId));

export const describePieces = (pieces: Pieces): string =>
  pieces
    .map((piece) =>
      [
        piece.takeId,
        piece.start.toFixed(2),
        piece.end.toFixed(2),
        piece.transpose,
      ].join(' '),
    )
    .join(', ');
