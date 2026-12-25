import { isAsLoud } from './heardPiece.js';
import { type VoiceCalibrationState } from './voiceCalibration.js';

export type VoiceScene =
  | 'ask'
  | 'lines'
  | 'count'
  | 'sing'
  | 'set'
  | 'limit'
  | 'silent'
  | 'short'
  | 'broken'
  | 'hand'
  | 'heard';

export const getVoiceScene = (
  state: VoiceCalibrationState,
  writing: boolean,
): VoiceScene => {
  const { step, picked, byHand, heard } = state;
  if (step === 'ask') {
    if (picked) {
      return 'lines';
    }
    return byHand ? 'hand' : 'ask';
  }
  if (step === 'singing') {
    return writing ? 'sing' : 'count';
  }
  if (step === 'measuring') {
    return 'sing';
  }
  if (step !== 'done') {
    return step;
  }
  if (byHand) {
    return 'heard';
  }
  return heard && isAsLoud(heard) ? 'set' : 'limit';
};
