import { getOutputLatencyFrameCount } from '@musetric/engine';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationSliderProps } from './CalibrationSlider.js';

const mostMs = 600;
const stepMs = 10;

export const useNumberByHand = (): CalibrationSliderProps => {
  const { t } = useTranslation();
  const frameCount = useEngineStore(getOutputLatencyFrameCount);
  const value = Math.round((frameCount / engine.opened.sampleRate) * 1000);
  return {
    text: t('pages.project.calibration.milliseconds', { value }),
    label: t('pages.project.calibration.byHand.label'),
    lessLabel: t('pages.project.calibration.byHand.less'),
    moreLabel: t('pages.project.calibration.byHand.more'),
    value,
    min: 0,
    max: mostMs,
    step: stepMs,
    onChange: (next) => {
      engine.calibration.setOutputLatencyMs(
        Math.min(mostMs, Math.max(0, Math.round(next))),
      );
    },
  };
};
