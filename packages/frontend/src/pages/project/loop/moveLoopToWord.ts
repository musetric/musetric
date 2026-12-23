import { type api } from '@musetric/api';
import { isLoopFixed, isRecording } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { isSubtitleWordInRange } from '../subtitle/subtitleLoopBands.js';
import { moveLoop } from './loopActions.js';
import { getLoopOfLine, getWord, type SubtitleWordRef } from './loopRange.js';

export const moveLoopToWord = (
  subtitle: readonly api.subtitle.Segment[],
  word: SubtitleWordRef,
): boolean => {
  const state = engine.store.get();
  if (!state.range) {
    return false;
  }
  const { sampleRate } = engine.opened;
  if (isSubtitleWordInRange(getWord(subtitle, word), state.range, sampleRate)) {
    return isRecording(state);
  }
  if (!isLoopFixed(state)) {
    moveLoop(
      getLoopOfLine(subtitle, word.segmentIndex, { ...state, sampleRate }),
    );
  }
  return true;
};
