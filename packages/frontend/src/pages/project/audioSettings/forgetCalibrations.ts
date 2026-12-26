import { isRecording } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { useProjectStore } from '../store.js';

export const forgetCalibrations = (): void => {
  const state = engine.store.get();
  if (isRecording(state) || state.calibrating) {
    return;
  }
  engine.calibration.forget();
  engine.voiceLevel.forget();
  useProjectStore.getState().tellCalibrationsForgotten();
};
