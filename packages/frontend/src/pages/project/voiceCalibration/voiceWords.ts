import { type VoiceLevelState } from '@musetric/engine';
import { type TFunction } from 'i18next';
import { type HandleWords } from '../calibration/HandleSentence.js';
import { type MissedVoice } from './findVoice.js';
import { type VoicePhase } from './useVoicePhase.js';
import { type VoiceCalibrationState } from './voiceCalibrationState.js';
import {
  getBesideDb,
  getMark,
  type VoiceHandle,
  wholeDb,
} from './voiceHandle.js';

const heardFirstSeconds = 0.4;

export const signGain = (gainDb: number): string => {
  const value = wholeDb(gainDb);
  return value > 0 ? `+${value}` : String(value);
};

const describeGain = (t: TFunction, gainDb: number): string =>
  t('pages.project.voiceCalibration.number.value', { value: signGain(gainDb) });

const describeBeside = (
  t: TFunction,
  besideDb: number,
  hasSinger: boolean,
): string => {
  const size = { value: Math.abs(besideDb) };
  if (besideDb === 0) {
    return hasSinger
      ? t('pages.project.voiceCalibration.beside.singer.same')
      : t('pages.project.voiceCalibration.beside.usual.same');
  }
  if (hasSinger) {
    return besideDb < 0
      ? t('pages.project.voiceCalibration.beside.singer.quieter', size)
      : t('pages.project.voiceCalibration.beside.singer.louder', size);
  }
  return besideDb < 0
    ? t('pages.project.voiceCalibration.beside.usual.quieter', size)
    : t('pages.project.voiceCalibration.beside.usual.louder', size);
};

export const describeKept = (
  t: TFunction,
  voiceLevel: VoiceLevelState,
  hasSinger: boolean,
): string => {
  const { gainDb, singerGainDb } = voiceLevel;
  const number = describeGain(t, gainDb);
  const besideDb = getBesideDb({ gainDb, markDb: singerGainDb });
  return besideDb === undefined
    ? t('pages.project.audioSettings.voiceLevel.manual', { number })
    : t('pages.project.audioSettings.voiceLevel.calibrated', {
        number,
        standing: describeBeside(t, besideDb, hasSinger),
      });
};

export const describeStanding = (
  t: TFunction,
  handle: VoiceHandle,
  hasSinger: boolean,
): HandleWords | undefined => {
  const besideDb = getBesideDb(handle);
  if (besideDb === undefined) {
    return undefined;
  }
  if (besideDb === 0) {
    return {
      text: hasSinger
        ? t('pages.project.voiceCalibration.words.same.singer')
        : t('pages.project.voiceCalibration.words.same.usual'),
      tone: 'good',
    };
  }
  return {
    text: describeBeside(t, besideDb, hasSinger),
    tone: wholeDb(handle.gainDb) === getMark(handle.markDb) ? 'wrong' : 'calm',
  };
};

export const describeRefusal = (t: TFunction): HandleWords => ({
  text: t('pages.project.voiceCalibration.words.refused'),
  tone: 'wrong',
});

export const describeSilence = (t: TFunction): HandleWords => ({
  text: t('pages.project.voiceCalibration.words.silentFirst'),
  tone: 'calm',
});

export type ToldVoice = {
  phase: VoicePhase;
  handle: VoiceHandle;
  heardSeconds: number;
  onSpeaker: boolean;
};

export const describeVoice = (
  t: TFunction,
  state: VoiceCalibrationState,
  told: ToldVoice,
): HandleWords => {
  const { missed, hand } = state;
  const { phase, handle, heardSeconds, onSpeaker } = told;
  const missedWords: Record<MissedVoice, string> = {
    silent: t('pages.project.voiceCalibration.words.silent'),
    noisy: t('pages.project.voiceCalibration.words.noisy'),
    short: t('pages.project.voiceCalibration.words.short'),
    broken: t('pages.project.voiceCalibration.words.broken'),
  };
  if (missed) {
    return { text: missedWords[missed], tone: 'wrong' };
  }
  if (phase === 'counting') {
    return {
      text: t('pages.project.voiceCalibration.words.ready'),
      tone: 'calm',
    };
  }
  if (phase === 'measuring' && onSpeaker) {
    return {
      text: t('pages.project.voiceCalibration.words.cleaning'),
      tone: 'calm',
    };
  }
  const listens =
    phase === 'measuring' || (!onSpeaker && heardSeconds < heardFirstSeconds);
  if (phase !== 'open' && listens) {
    return {
      text: t('pages.project.voiceCalibration.words.listening'),
      tone: 'calm',
    };
  }
  const standing = describeStanding(t, handle, true);
  if (phase === 'singing' && (hand === undefined || !standing)) {
    return {
      text: t('pages.project.voiceCalibration.words.singing'),
      tone: 'working',
    };
  }
  return (
    standing ?? {
      text:
        hand === undefined
          ? t('pages.project.voiceCalibration.words.alone')
          : t('pages.project.voiceCalibration.words.turned'),
      tone: 'calm',
    }
  );
};
