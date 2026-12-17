import { engine } from '../../../engine/engine.js';
import { type CalibrationPrompt, useProjectStore } from '../store.js';

export const openCalibration = async (prompt: CalibrationPrompt) => {
  const { setAudioSettingsOpen, setCalibrationPrompt } =
    useProjectStore.getState();
  if (prompt === 'settings') {
    setAudioSettingsOpen(false);
  }
  if (await engine.microphoneAccess.request()) {
    setCalibrationPrompt(prompt);
  }
};
