import { type VoiceLevelState } from '@musetric/engine';
import {
  type MissedVoice,
  type UnheardVoice,
  type VoiceFinder,
} from './findVoice.js';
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
  ending?: 'stopped' | UnheardVoice;
};

export const isRouteLeft = (singing: Singing, now: SingingRoute): boolean =>
  singing.route.inputKey !== now.inputKey ||
  singing.route.songReachesMicrophone !== now.songReachesMicrophone;

export const isUnheard = (singing: Singing): boolean =>
  singing.ending === 'silent' || singing.ending === 'noisy';

export const tellMissed = (
  singing: Singing,
  missed: MissedVoice | undefined,
): MissedVoice | undefined => {
  const { ending } = singing;
  if (ending === 'stopped') {
    return missed === 'broken' ? missed : undefined;
  }
  return ending ?? missed;
};
