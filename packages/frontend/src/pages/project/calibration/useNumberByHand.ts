import { getOutputLatencyFrameCount } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationMessage } from './CalibrationFrame.js';
import { type CalibrationNumberProps } from './CalibrationNumber.js';

const mostMs = 600;
const stepMs = 10;

export const useNumberByHand = (
  message: CalibrationMessage,
): CalibrationNumberProps => {
  const { t } = useTranslation();
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const delay = frameCount / engine.opened.sampleRate;
  return {
    text: t('pages.project.calibration.chip.set', {
      seconds: delay.toFixed(2),
    }),
    source: message.headline,
    note: message.body,
    label: t('pages.project.calibration.byHand.label'),
    lessLabel: t('pages.project.calibration.byHand.less'),
    moreLabel: t('pages.project.calibration.byHand.more'),
    value: Math.round((delay * 1000) / stepMs) * stepMs,
    min: 0,
    max: mostMs,
    step: stepMs,
    onChange: (value) => {
      const steps = Math.round(value / stepMs);
      engine.calibration.setOutputLatencyMs(
        Math.min(mostMs, Math.max(0, steps * stepMs)),
      );
    },
  };
};
