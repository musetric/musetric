import { type SubtitleWordRef } from '../loop/loopRange.js';

export type SubtitlePieces = {
  isMovable: () => boolean;
  select: (
    anchor: SubtitleWordRef,
    current: SubtitleWordRef,
    grabbed: boolean,
  ) => void;
  drop: (
    anchor: SubtitleWordRef,
    current: SubtitleWordRef,
    grabbed: boolean,
  ) => void;
  moveToWord: (word: SubtitleWordRef) => boolean;
};
