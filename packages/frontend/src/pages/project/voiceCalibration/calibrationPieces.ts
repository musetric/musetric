import { type api } from '@musetric/api';
import { engine } from '../../../engine/engine.js';
import { loopPiece } from '../loop/loopPiece.js';
import { getWord, isWordBefore } from '../loop/loopRange.js';
import { loopView } from '../loop/loopView.js';
import { type PieceModel } from '../piece/pieceModel.js';
import { type SubtitlePieces } from '../subtitle/subtitlePieces.js';
import { type VoiceCalibration } from './voiceCalibration.js';

export const createCalibrationPiece = (
  calibration: VoiceCalibration,
): PieceModel => ({
  ...loopPiece,
  moveEdge: (edge, position) => {
    const seconds = position / engine.opened.sampleRate;
    loopView.stop();
    if (edge === 'from') {
      calibration.dragStart(seconds);
    } else {
      calibration.dragEnd(seconds);
    }
    return { limited: false };
  },
  dropEdge: calibration.drop,
});

export const createCalibrationWords = (
  calibration: VoiceCalibration,
  subtitle: readonly api.subtitle.Segment[],
): SubtitlePieces => ({
  isMovable: () => engine.store.get().loopTryPhase === undefined,
  select: (anchor, current, grabbed) => {
    const isEarlier = isWordBefore(current, anchor);
    const word = getWord(subtitle, current);
    if (!grabbed) {
      const other = getWord(subtitle, anchor);
      calibration.dragOver(
        Math.min(other.start, word.start),
        Math.max(other.end, word.end),
      );
    } else if (isEarlier) {
      calibration.dragStart(word.start);
    } else {
      calibration.dragEnd(word.end);
    }
  },
  drop: calibration.drop,
  moveToWord: (word) => {
    calibration.goTo(getWord(subtitle, word).start);
    return true;
  },
});
