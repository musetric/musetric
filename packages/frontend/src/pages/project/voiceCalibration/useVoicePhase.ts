import { isTryWriting } from '@musetric/engine';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { type VoiceCalibrationState } from './voiceCalibrationState.js';

export type VoicePhase = VoiceCalibrationState['step'] | 'counting';

export const useVoicePhase = (state: VoiceCalibrationState): VoicePhase => {
  const { step, silence } = state;
  const sings = useEngineClock((clock, song) =>
    silence
      ? clock >= silence.to * engine.opened.sampleRate
      : isTryWriting(song, clock),
  );
  return step === 'singing' && !sings ? 'counting' : step;
};
