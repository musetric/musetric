import {
  isAtGainLimit,
  leastFarSeconds,
  leastPieceSungSeconds,
  type SongPiece,
} from '@musetric/engine';
import { type TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationMessage } from '../calibration/CalibrationFrame.js';
import { type HeardPiece, isAsLoud } from './heardPiece.js';
import { type VoiceCalibrationState } from './voiceCalibration.js';

const leastMargin = 0.6;
const beginningSeconds = 1.5;
const calm = 'text.primary';

const formatDb = (db: number) => {
  const size = Math.abs(db);
  return size.toFixed(size >= 10 ? 0 : 1);
};

const describePiece = (t: TFunction, piece: SongPiece): CalibrationMessage => ({
  headline: t('pages.project.voiceCalibration.piece.title', {
    seconds: piece.sungSeconds.toFixed(0),
  }),
  body:
    piece.sungSeconds < leastPieceSungSeconds + leastMargin
      ? t('pages.project.voiceCalibration.piece.least')
      : t('pages.project.voiceCalibration.piece.enough', {
          seconds: leastPieceSungSeconds,
        }),
  color: calm,
});

const describeSinging = (
  t: TFunction,
  piece: SongPiece,
  passed: number,
): CalibrationMessage => {
  if (passed < 0) {
    return {
      headline: t('pages.project.voiceCalibration.runUp.title'),
      body: t('pages.project.voiceCalibration.runUp.text'),
      color: calm,
    };
  }
  const left = Math.ceil(piece.toSeconds - piece.fromSeconds) - passed;
  return {
    headline:
      passed < beginningSeconds
        ? t('pages.project.voiceCalibration.sing.now')
        : t('pages.project.voiceCalibration.sing.title', {
            seconds: Math.max(1, left),
          }),
    body: t('pages.project.voiceCalibration.sing.text'),
    color: calm,
  };
};

const describeRest = (
  t: TFunction,
  restDb: number,
  limited: boolean,
): CalibrationMessage => {
  const value = formatDb(restDb);
  const quieter = restDb < 0;
  const headline = quieter
    ? t('pages.project.voiceCalibration.rest.quieter', { value })
    : t('pages.project.voiceCalibration.rest.louder', { value });
  if (!limited) {
    return {
      headline,
      body: t('pages.project.voiceCalibration.rest.byHand'),
      color: calm,
    };
  }
  return {
    headline,
    body: quieter
      ? t('pages.project.voiceCalibration.rest.closer')
      : t('pages.project.voiceCalibration.rest.further'),
    color: 'warning.main',
  };
};

const describeHeard = (
  t: TFunction,
  heard: HeardPiece,
  limited: boolean,
): CalibrationMessage => {
  const { offsetDb, addedDb } = heard;
  if (!isAsLoud(heard)) {
    return describeRest(t, offsetDb + addedDb, limited);
  }
  if (isAsLoud({ ...heard, addedDb: 0 })) {
    return {
      headline: t('pages.project.voiceCalibration.done.title'),
      body: t('pages.project.voiceCalibration.done.same'),
      color: 'success.main',
    };
  }
  const value = formatDb(offsetDb);
  return {
    headline: t('pages.project.voiceCalibration.done.title'),
    body:
      offsetDb < 0
        ? t('pages.project.voiceCalibration.done.quieter', { value })
        : t('pages.project.voiceCalibration.done.louder', { value }),
    color: 'success.main',
  };
};

export const useVoiceCalibrationMessage = (
  state: VoiceCalibrationState,
): CalibrationMessage => {
  const { t } = useTranslation();
  const { piece, step, dragged, heard } = state;
  const { sampleRate } = engine.opened;
  const limited = useEngineStore((engineState) =>
    isAtGainLimit(engineState.voiceLevel.gainDb),
  );
  const passed = useEngineClock((clock) =>
    piece ? Math.floor(clock / sampleRate - piece.fromSeconds) : 0,
  );

  if (piece && dragged) {
    return describePiece(t, piece);
  }
  if (piece && step === 'singing') {
    return describeSinging(t, piece, passed);
  }
  if (step === 'measuring') {
    return {
      headline: t('pages.project.audioSettings.voiceLevel.measuring'),
      body: '',
      color: calm,
    };
  }
  if (heard && step === 'done') {
    return describeHeard(t, heard, limited);
  }
  if (step === 'short') {
    return {
      headline: t('pages.project.voiceCalibration.short.title'),
      body: t('pages.project.voiceCalibration.short.text', {
        seconds: leastFarSeconds,
      }),
      color: 'warning.main',
    };
  }
  if (step === 'silent') {
    return {
      headline: t('pages.project.voiceCalibration.silent.title'),
      body: t('pages.project.voiceCalibration.silent.text'),
      color: 'warning.main',
    };
  }
  return {
    headline: t('pages.project.voiceCalibration.ask.title'),
    body: t('pages.project.voiceCalibration.ask.text'),
    color: calm,
  };
};
