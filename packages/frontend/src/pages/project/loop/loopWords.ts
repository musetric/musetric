import { type api } from '@musetric/api';
import { isLoopFixed, isRecording, isTryRunning } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { isSubtitleWordInRange } from '../subtitle/subtitleLoopBands.js';
import {
  type GrabbedEdge,
  type SubtitlePieces,
} from '../subtitle/subtitlePieces.js';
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
  isSameWord,
  isWordBefore,
  minLoopSeconds,
  type SubtitleWordRef,
} from './loopRange.js';

const getMovedEdge = (
  anchor: SubtitleWordRef,
  current: SubtitleWordRef,
  grabbed: GrabbedEdge | undefined,
): PieceEdge => {
  if (isSameWord(current, anchor)) {
    return grabbed?.edge ?? 'to';
  }
  return isWordBefore(current, anchor) ? 'from' : 'to';
};

export const createLoopWords = (
  subtitle: readonly api.subtitle.Segment[],
): SubtitlePieces => {
  const getRange = (
    anchor: SubtitleWordRef,
    current: SubtitleWordRef,
    grabbed: GrabbedEdge | undefined,
  ) => {
    if (grabbed && isSameWord(current, grabbed.word)) {
      return grabbed.range;
    }
    const { sampleRate } = engine.opened;
    const range = getLoopForWords(subtitle, anchor, current, {
      ...engine.store.get(),
      sampleRate,
    });
    if (!grabbed || grabbed.edge !== getMovedEdge(anchor, current, grabbed)) {
      return range;
    }
    const moved =
      grabbed.edge === 'from'
        ? { ...grabbed.range, fromFrame: range.fromFrame }
        : { ...grabbed.range, toFrame: range.toFrame };
    return moved.toFrame - moved.fromFrame < minLoopSeconds * sampleRate
      ? range
      : moved;
  };

  return {
    isMovable: () => {
      const state = engine.store.get();
      return !isLoopFixed(state) && isLoopAvailable(state);
    },
    select: (anchor, current, grabbed) => {
      previewLoop(
        getRange(anchor, current, grabbed),
        getMovedEdge(anchor, current, grabbed),
      );
    },
    drop: (anchor, current, grabbed) => {
      const range = getRange(anchor, current, grabbed);
      moveLoop(
        range,
        grabbed
          ? getLoopEdgePreview(
              range,
              getMovedEdge(anchor, current, grabbed),
              engine.opened.sampleRate,
            )
          : undefined,
      );
    },
    moveToWord: (word, startFrame) => {
      const state = engine.store.get();
      if (!state.range) {
        return 'seek';
      }
      if (isTryRunning(state)) {
        return 'refused';
      }
      const { sampleRate } = engine.opened;
      if (
        isSubtitleWordInRange(getWord(subtitle, word), state.range, sampleRate)
      ) {
        return isRecording(state) ? 'refused' : 'seek';
      }
      const range = getLoopOfLine(subtitle, word.segmentIndex, {
        ...state,
        sampleRate,
      });
      void leaveLoop({
        kind: 'loop',
        range,
        startFrame: Math.max(range.fromFrame, startFrame),
      });
      return 'moved';
    },
  };
};
