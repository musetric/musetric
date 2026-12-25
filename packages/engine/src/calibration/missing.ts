import { type EngineState, getCalibrationNeeded } from '../state.js';

export type MissingCalibration = 'timing' | 'voice' | 'both';

const nameMissing = (
  timing: boolean,
  voice: boolean,
): MissingCalibration | undefined => {
  if (timing) {
    return voice ? 'both' : 'timing';
  }
  return voice ? 'voice' : undefined;
};

type MissingState = Pick<
  EngineState,
  | 'latencySource'
  | 'latencyDevicePairKey'
  | 'calibrationSkippedPairKeys'
  | 'voiceLevel'
>;

export const getMissingCalibration = (
  state: MissingState,
): MissingCalibration | undefined =>
  nameMissing(getCalibrationNeeded(state), state.voiceLevel.missing);

export const getMarkedCalibration = (
  state: MissingState & Pick<EngineState, 'latencyUnheard'>,
): MissingCalibration | undefined =>
  nameMissing(
    getCalibrationNeeded(state) && !state.latencyUnheard,
    state.voiceLevel.missing,
  );
