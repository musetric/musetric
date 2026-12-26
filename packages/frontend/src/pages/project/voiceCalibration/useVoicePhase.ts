import { isTryWriting } from '@musetric/engine';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { type VoiceCalibrationState } from './voiceCalibrationState.js';

export type VoicePhase = VoiceCalibrationState['step'] | 'counting';

export const useVoicePhase = (state: VoiceCalibrationState): VoicePhase => {
  const { step } = state;
  const writing = useEngineClock((clock, song) => isTryWriting(song, clock));
  return step === 'singing' && !writing ? 'counting' : step;
};
