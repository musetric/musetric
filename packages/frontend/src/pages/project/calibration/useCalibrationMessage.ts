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
import { type LastTake } from './useLastTake.js';

const underThumbMs = 15;

const isMarkSeen = (value: number, mark: number | undefined): boolean =>
  mark !== undefined && Math.abs(value - mark) > underThumbMs;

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
      color: 'text.primary',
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
      color: 'warning.main',
    },
  };
  return messages[last];
};

const useByHandMessage = (
  headphones: boolean,
  valueMs: number,
  lastTake: LastTake | undefined,
): CalibrationMessage => {
  const { t } = useTranslation();
  const source = useEngineStore((state) => state.latencySource);
  if (lastTake) {
    return {
      headline: t('pages.project.calibration.lastTake.title'),
      body: isMarkSeen(valueMs, lastTake.fittingMs)
        ? t('pages.project.calibration.lastTake.fits')
        : t('pages.project.calibration.lastTake.drag'),
      color: 'text.primary',
    };
  }
  const sources: Record<RecordingLatencySource, string> = {
    calibrated: headphones
      ? t('pages.project.calibration.byHand.calibrated.headphones')
      : t('pages.project.calibration.byHand.calibrated.output'),
    estimated: headphones
      ? t('pages.project.calibration.byHand.estimated.headphones')
      : t('pages.project.calibration.byHand.estimated.output'),
    manual: t('pages.project.calibration.byHand.manual'),
  };
  return {
    headline: headphones
      ? t('pages.project.calibration.byHand.title.headphones')
      : t('pages.project.calibration.byHand.title.output'),
    body: sources[source],
    color: 'text.primary',
  };
};

export type CalibrationMessageOptions = {
  phase: CalibrationPhase;
  texts: CalibrationTexts;
  headphones: boolean;
  valueMs: number;
  lastTake?: LastTake;
};

export const useCalibrationMessage = (
  options: CalibrationMessageOptions,
): CalibrationMessage => {
  const { phase, texts, headphones, valueMs, lastTake } = options;
  const { t } = useTranslation();
  const byHand = useByHandMessage(headphones, valueMs, lastTake);
  const listening = useListeningMessage(texts);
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
    byHand,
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
