import { type MissedVoice, type VoiceFinder } from './findVoice.js';
import { type VoiceListening } from './playPiece.js';

export type Singing = {
  inputKey: string;
  listening: VoiceListening;
  find: VoiceFinder;
  letGo: () => void;
  ending?: 'stopped' | 'silent';
};

export const tellMissed = (
  singing: Singing,
  missed: MissedVoice | undefined,
): MissedVoice | undefined => {
  const { ending } = singing;
  if (ending === 'silent') {
    return ending;
  }
  return ending === 'stopped' && missed !== 'broken' ? undefined : missed;
};
