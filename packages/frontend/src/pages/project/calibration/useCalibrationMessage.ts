import {
  type CalibrationClick,
  type RecordingLatencySource,
} from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationMessage } from './CalibrationFrame.js';
import { type CalibrationTexts } from './calibrationTexts.js';
import { getLastJudgedClick } from './clicks.js';
import { type CalibrationPhase } from './useCalibrationFlow.js';

const useListeningMessage = (texts: CalibrationTexts): CalibrationMessage => {
  const { t } = useTranslation();
  const clicks = useEngineStore((state) => state.calibrationClicks);
  const preparing = useEngineStore((state) => state.microphonePreparing);
  const last = getLastJudgedClick(clicks);
  if (preparing) {
    return {
      headline: t('pages.project.calibration.listening.preparing'),
      body: texts.hold,
      color: 'text.primary',
    };
  }
  if (!last) {
    return {
      headline: t('pages.project.calibration.listening.ready'),
      body: texts.hold,
      color: 'text.primary',
    };
  }
  const messages: Record<CalibrationClick, CalibrationMessage> = {
    pending: {
      headline: t('pages.project.calibration.listening.ready'),
      body: texts.hold,
      color: 'text.primary',
    },
    clear: {
      headline: texts.clear,
      body: texts.hold,
      color: 'success.main',
    },
    faint: {
      headline: t('pages.project.calibration.quiet.title'),
      body: texts.faint,
      color: 'warning.main',
    },
    stray: {
      headline: t('pages.project.calibration.listening.ready'),
      body: texts.hold,
      color: 'text.primary',
    },
    missed: {
      headline: t('pages.project.calibration.silent.title'),
      body: texts.missed,
      color: 'error.light',
    },
  };
  return messages[last];
};

export const useCalibrationMessage = (
  phase: CalibrationPhase,
  texts: CalibrationTexts,
  headphones: boolean,
): CalibrationMessage => {
  const { t } = useTranslation();
  const listening = useListeningMessage(texts);
  const source = useEngineStore((state) => state.latencySource);
  const sources: Record<RecordingLatencySource, string> = {
    calibrated: t('pages.project.calibration.byHand.source.calibrated'),
    estimated: t('pages.project.calibration.byHand.source.estimated'),
    manual: t('pages.project.calibration.byHand.source.manual'),
  };
  const result = headphones
    ? t('pages.project.calibration.result.headphones')
    : t('pages.project.calibration.result.output');
  const failure = (headline: string, body: string): CalibrationMessage => ({
    headline,
    body,
    color: 'warning.main',
  });
  const messages: Record<CalibrationPhase, CalibrationMessage> = {
    ask: {
      headline: texts.ask,
      body: texts.place,
      color: 'text.primary',
    },
    measuring: listening,
    done: {
      headline: t('pages.project.calibration.result.title'),
      body: result,
      color: 'success.main',
    },
    byHand: {
      headline: sources[source],
      body: headphones
        ? t('pages.project.calibration.byHand.note.headphones')
        : t('pages.project.calibration.byHand.note.output'),
      color: 'text.secondary',
    },
    noisy: failure(
      t('pages.project.calibration.noisy.title'),
      t('pages.project.calibration.noisy.text'),
    ),
    quiet: failure(t('pages.project.calibration.quiet.title'), texts.quiet),
    unsteady: failure(
      t('pages.project.calibration.unsteady.title'),
      t('pages.project.calibration.unsteady.text'),
    ),
    silent: failure(t('pages.project.calibration.silent.title'), texts.silent),
    failed: failure(
      t('pages.project.calibration.failed.title'),
      t('pages.project.calibration.failed.text'),
    ),
  };

  return messages[phase];
};
