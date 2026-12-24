import { leastPieceSungSeconds } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { type CalibrationMessage } from '../calibration/CalibrationFrame.js';
import { type VoiceCalibrationState } from './voiceCalibration.js';

const leastMargin = 0.6;
const beginningSeconds = 1.5;
const audibleRestDb = 0.75;

const formatDb = (db: number) => {
  const size = Math.abs(db);
  return size.toFixed(size >= 10 ? 0 : 1);
};

export const useVoiceCalibrationMessage = (
  state: VoiceCalibrationState,
): CalibrationMessage => {
  const { t } = useTranslation();
  const { piece, step, dragged, heard } = state;
  const { sampleRate } = engine.opened;
  const passed = useEngineClock((clock) =>
    piece ? Math.floor(clock / sampleRate - piece.fromSeconds) : 0,
  );
  const calm = 'text.primary';

  if (piece && dragged) {
    return {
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
    };
  }
  if (piece && step === 'singing') {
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
  }
  if (step === 'done' && heard) {
    const { offsetDb, addedDb } = heard;
    const restDb = offsetDb + addedDb;
    if (Math.abs(restDb) >= audibleRestDb) {
      const value = formatDb(restDb);
      return {
        headline:
          restDb < 0
            ? t('pages.project.voiceCalibration.rest.quieter', { value })
            : t('pages.project.voiceCalibration.rest.louder', { value }),
        body:
          restDb < 0
            ? t('pages.project.voiceCalibration.rest.closer')
            : t('pages.project.voiceCalibration.rest.further'),
        color: 'warning.main',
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
