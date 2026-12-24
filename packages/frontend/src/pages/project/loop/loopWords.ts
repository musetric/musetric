import { type api } from '@musetric/api';
import { isLoopFixed, isRecording } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { isSubtitleWordInRange } from '../subtitle/subtitleLoopBands.js';
import { type SubtitlePieces } from '../subtitle/subtitlePieces.js';
import {
  isLoopAvailable,
  leaveLoop,
  moveLoop,
  previewLoop,
} from './loopActions.js';
import {
  getLoopEdgePreview,
  getLoopForWords,
  getLoopOfLine,
  getWord,
  isWordBefore,
  type SubtitleWordRef,
} from './loopRange.js';

export const createLoopWords = (
  subtitle: readonly api.subtitle.Segment[],
): SubtitlePieces => {
  const getRange = (anchor: SubtitleWordRef, current: SubtitleWordRef) =>
    getLoopForWords(subtitle, anchor, current, {
      ...engine.store.get(),
      sampleRate: engine.opened.sampleRate,
    });

  return {
    isMovable: () => {
      const state = engine.store.get();
      return !isLoopFixed(state) && isLoopAvailable(state);
    },
    select: (anchor, current) => {
      previewLoop(getRange(anchor, current));
    },
    drop: (anchor, current, grabbed) => {
      const range = getRange(anchor, current);
      moveLoop(
        range,
        grabbed
          ? getLoopEdgePreview(
              range,
              isWordBefore(current, anchor) ? 'from' : 'to',
              engine.opened.sampleRate,
            )
          : undefined,
      );
    },
    moveToWord: (word) => {
      const state = engine.store.get();
      if (!state.range) {
        return false;
      }
      const { sampleRate } = engine.opened;
      if (
        isSubtitleWordInRange(getWord(subtitle, word), state.range, sampleRate)
      ) {
        return isRecording(state);
      }
      void leaveLoop({
        kind: 'loop',
        range: getLoopOfLine(subtitle, word.segmentIndex, {
          ...state,
          sampleRate,
        }),
      });
      return true;
    },
  };
};
