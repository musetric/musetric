import { type api } from '@musetric/api';
import { isRecording } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { isSubtitleWordInRange } from '../subtitle/subtitleLoopBands.js';
import { moveLoop } from './loopActions.js';
import { getLoopOfLine, getWord, type SubtitleWordRef } from './loopRange.js';

export const moveLoopToWord = (
  subtitle: readonly api.subtitle.Segment[],
  word: SubtitleWordRef,
): boolean => {
  const state = engine.store.get();
  if (state.loopStage === undefined) {
    return false;
  }
  const { sampleRate } = engine.opened;
  if (
    state.range &&
    isSubtitleWordInRange(getWord(subtitle, word), state.range, sampleRate)
  ) {
    return isRecording(state);
  }
  if (state.loopStage === 'range') {
    moveLoop(
      getLoopOfLine(subtitle, word.segmentIndex, { ...state, sampleRate }),
    );
  }
  return true;
};
