import { type VoiceLevelState } from '@musetric/engine';
import { type MissedVoice, type VoiceFinder } from './findVoice.js';
import { type VoiceListening } from './playPiece.js';

export type SingingRoute = Pick<
  VoiceLevelState,
  'inputKey' | 'songReachesMicrophone'
>;

export type Singing = {
  route: SingingRoute;
  listening: VoiceListening;
  find?: VoiceFinder;
  letGo: () => void;
  ending?: 'stopped' | 'silent';
};

export const isRouteLeft = (singing: Singing, now: SingingRoute): boolean =>
  singing.route.inputKey !== now.inputKey ||
  singing.route.songReachesMicrophone !== now.songReachesMicrophone;

export type MissedSinging = MissedVoice | 'failed';

export const tellMissed = (
  singing: Singing,
  missed: MissedSinging | undefined,
): MissedSinging | undefined => {
  const { ending } = singing;
  if (ending === 'silent') {
    return ending;
  }
  return ending === 'stopped' && missed !== 'broken' ? undefined : missed;
};
