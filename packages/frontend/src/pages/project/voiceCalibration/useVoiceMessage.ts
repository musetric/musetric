import {
  leastFarSeconds,
  leastPieceSungSeconds,
  type SongPiece,
} from '@musetric/engine';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationMessage } from '../calibration/CalibrationFrame.js';
import { type HeardPiece } from './heardPiece.js';
import { pickStanding } from './useVoiceNumber.js';
import { type VoiceScene } from './voiceScene.js';

export const calm = 'text.primary';
export const good = 'success.main';
export const wrong = 'warning.main';
const countSeconds = 3;
const roundSeconds = 5;

const readSeconds = (piece: SongPiece) =>
  Math.ceil(
    (piece.toSeconds - piece.fromSeconds + countSeconds) / roundSeconds,
  ) * roundSeconds;

const describeAsk = (t: TFunction, lineCount: number): string => {
  if (lineCount === 1) {
    return t('pages.project.voiceCalibration.ask.title.one');
  }
  return lineCount === 2
    ? t('pages.project.voiceCalibration.ask.title.two')
    : t('pages.project.voiceCalibration.ask.title.many');
};

export const describeSet = (t: TFunction, raisedDb: number): string => {
  const value = Math.round(Math.abs(raisedDb));
  if (value === 0) {
    return t('pages.project.voiceCalibration.set.same');
  }
  return raisedDb > 0
    ? t('pages.project.voiceCalibration.set.raised', { value })
    : t('pages.project.voiceCalibration.set.lowered', { value });
};

export const describeLimit = (
  t: TFunction,
  restDb: number,
): CalibrationMessage => {
  const value = Math.round(Math.abs(restDb));
  return restDb < 0
    ? {
        headline: t('pages.project.voiceCalibration.limit.quieter.title'),
        body: t('pages.project.voiceCalibration.limit.quieter.text', { value }),
        color: wrong,
      }
    : {
        headline: t('pages.project.voiceCalibration.limit.louder.title'),
        body: t('pages.project.voiceCalibration.limit.louder.text', { value }),
        color: wrong,
      };
};

export const describeOpened = (
  t: TFunction,
  aside: number,
  seconds: number,
): CalibrationMessage => {
  const size = { value: Math.abs(aside) };
  return {
    headline: pickStanding(aside, {
      same: t('pages.project.voiceCalibration.ask.set.same'),
      under: t('pages.project.voiceCalibration.ask.set.under', size),
      over: t('pages.project.voiceCalibration.ask.set.over', size),
    }),
    body: t('pages.project.voiceCalibration.ask.set.text', { seconds }),
    color: calm,
  };
};

const describeHeard = (t: TFunction, aside: number): CalibrationMessage => {
  const size = { value: Math.abs(aside) };
  return {
    headline: pickStanding(aside, {
      same: t('pages.project.voiceCalibration.heard.same'),
      under: t('pages.project.voiceCalibration.heard.under', size),
      over: t('pages.project.voiceCalibration.heard.over', size),
    }),
    body: t('pages.project.voiceCalibration.heard.text'),
    color: calm,
  };
};

export type ToldPiece = {
  scene: VoiceScene;
  piece: SongPiece;
  lineCount: number;
  heard?: HeardPiece;
  microphone: string;
  fromSettings: boolean;
};

export const useVoiceMessage = (told: ToldPiece): CalibrationMessage => {
  const { t } = useTranslation();
  const { scene, piece, lineCount, microphone, fromSettings } = told;
  const { offsetDb = 0, addedDb = 0, raisedDb = 0 } = told.heard ?? {};
  const { set, singerGainDb, asideDb } = useEngineStore(
    (state) => state.voiceLevel,
  );
  const sung = singerGainDb !== undefined;
  const seconds = readSeconds(piece);
  const aside = Math.round(asideDb) || 0;

  const messages: Record<VoiceScene, CalibrationMessage> = {
    ask:
      fromSettings && set && sung
        ? describeOpened(t, aside, seconds)
        : {
            headline: describeAsk(t, lineCount),
            body: t('pages.project.voiceCalibration.ask.text', { seconds }),
            color: calm,
          },
    lines: {
      headline: t('pages.project.voiceCalibration.lines.title'),
      body: t('pages.project.voiceCalibration.lines.text', {
        seconds: leastPieceSungSeconds,
      }),
      color: calm,
    },
    count: {
      headline: t('pages.project.voiceCalibration.count.title'),
      body: t('pages.project.voiceCalibration.count.text'),
      color: calm,
    },
    sing: {
      headline: t('pages.project.voiceCalibration.sing.title'),
      body: t('pages.project.voiceCalibration.sing.text'),
      color: calm,
    },
    set: {
      headline: t('pages.project.voiceCalibration.set.title'),
      body: describeSet(t, raisedDb),
      color: good,
    },
    limit: describeLimit(t, offsetDb + addedDb),
    silent: {
      headline: t('pages.project.voiceCalibration.silent.title'),
      body: t('pages.project.voiceCalibration.silent.text', { microphone }),
      color: wrong,
    },
    short: {
      headline: t('pages.project.voiceCalibration.short.title'),
      body: t('pages.project.voiceCalibration.short.text', {
        seconds: leastFarSeconds,
      }),
      color: wrong,
    },
    broken: {
      headline: t('pages.project.voiceCalibration.broken.title'),
      body: t('pages.project.voiceCalibration.broken.text'),
      color: wrong,
    },
    hand: {
      headline: t('pages.project.voiceCalibration.hand.title'),
      body: sung
        ? t('pages.project.voiceCalibration.hand.sung')
        : t('pages.project.voiceCalibration.hand.guess'),
      color: calm,
    },
    heard: describeHeard(t, aside),
  };
  return messages[scene];
};
