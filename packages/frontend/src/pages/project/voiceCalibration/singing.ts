import { type VoiceLevelState } from '@musetric/engine';
import { pageLog } from '../../../log/pageLog.js';
import { type FoundVoice, type VoiceFinder } from './findVoice.js';
import { type VoiceListening } from './playPiece.js';

export type SingingRoute = Pick<
  VoiceLevelState,
  'inputKey' | 'songReachesMicrophone'
>;

export type SingingEnd = 'whole' | 'stopped' | 'left' | 'closed' | 'cut';

export type Singing = {
  route: SingingRoute;
  presetDb: number;
  hand?: number;
  listening: VoiceListening;
  find?: VoiceFinder;
  letGo: () => void;
  ending?: SingingEnd;
};

export const isRouteLeft = (singing: Singing, now: SingingRoute): boolean =>
  singing.route.inputKey !== now.inputKey ||
  singing.route.songReachesMicrophone !== now.songReachesMicrophone;

const endWords: Record<SingingEnd, string> = {
  whole: 'the piece was over',
  stopped: 'Stop was pressed',
  left: 'the microphone or the output changed',
  closed: 'the window was closed',
  cut: 'the recording ended by itself',
};

const describeFound = (
  found: FoundVoice | undefined,
  gainDb: number,
): string => {
  if (!found) {
    return 'nothing was measured';
  }
  const heard = `${found.sungSeconds.toFixed(1)} s of singing heard`;
  if ('missed' in found) {
    return `${heard}, no number: ${found.missed}`;
  }
  const { offsetDb, advice } = found;
  const number = `${heard}, found ${(gainDb - offsetDb).toFixed(1)} dB`;
  return advice ? `${number}, advice: ${advice}` : number;
};

export const logSinging = (
  singing: Singing,
  found: FoundVoice | undefined,
  gainDb: number,
): void => {
  const { ending = 'cut', presetDb } = singing;
  pageLog.write(
    `microphone volume: ${endWords[ending]}, it stood at ${presetDb.toFixed(1)} dB, ${describeFound(found, gainDb)}`,
  );
};
