import { type EngineState, getMarkedCalibration } from '@musetric/engine';
import { type CalibrationPrompt, getAskedTake } from '../store.js';

export type Calibration = 'timing' | 'voice';

type CalibrationState = Parameters<typeof getMarkedCalibration>[0];

export const isOtherMissing = (
  state: Pick<EngineState, keyof CalibrationState>,
  calibration: Calibration,
): boolean => {
  const missing = getMarkedCalibration(state);
  return missing !== undefined && missing !== calibration;
};

export type CalibrationEnd = 'next' | 'start' | 'done';

export const getCalibrationEnd = (
  prompt: CalibrationPrompt | undefined,
  goesOn: boolean,
): CalibrationEnd => {
  if (goesOn) {
    return 'next';
  }
  return getAskedTake(prompt) ? 'start' : 'done';
};
