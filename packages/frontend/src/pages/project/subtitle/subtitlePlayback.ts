import { type EngineState } from '@musetric/engine';
import { getSongProgress } from '../../../engine/enginePosition.js';

export const getSubtitlePlaybackTime = (
  frameIndex: number,
  state: EngineState,
): number => state.duration * getSongProgress(frameIndex, state);
