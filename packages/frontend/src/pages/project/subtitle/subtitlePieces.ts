import { type EngineRange } from '@musetric/engine';
import { type SubtitleWordRef } from '../loop/loopRange.js';
import { type PieceEdge } from '../piece/pieceModel.js';

export type GrabbedEdge = {
  edge: PieceEdge;
  word: SubtitleWordRef;
  range: EngineRange;
};

export type SubtitleWordMove = 'seek' | 'moved' | 'refused';

export type SubtitlePieces = {
  isMovable: () => boolean;
  select: (
    anchor: SubtitleWordRef,
    current: SubtitleWordRef,
    grabbed: GrabbedEdge | undefined,
  ) => void;
  drop: (
    anchor: SubtitleWordRef,
    current: SubtitleWordRef,
    grabbed: GrabbedEdge | undefined,
  ) => void;
  moveToWord: (word: SubtitleWordRef, startFrame: number) => SubtitleWordMove;
};
