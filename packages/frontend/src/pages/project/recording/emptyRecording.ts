import { type api } from '@musetric/api';
import {
  type EngineState,
  getActiveRecording,
  isRecording,
} from '@musetric/engine';

export const getShownEmptyRecording = (
  state: Pick<EngineState, 'recordings' | 'transport' | 'loopSelectedTryId'>,
): api.recording.Item | undefined => {
  const active = getActiveRecording(state);
  const covered = isRecording(state) || state.loopSelectedTryId !== undefined;
  return active?.empty && !covered ? active : undefined;
};
