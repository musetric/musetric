import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type CalibrationPrompt, useProjectStore } from '../store.js';
import { type TakeSong } from '../takeSong.js';
import {
  type Calibration,
  type CalibrationEnd,
  getCalibrationEnd,
  isOtherMissing,
} from './calibrationOrder.js';
import { openOther, requestAskedTake } from './takeActions.js';

export const useCalibrationStep = (
  calibration: Calibration,
): string | undefined => {
  const { t } = useTranslation();
  const follows = useProjectStore((state) => state.calibrationFollows);
  const goesOn = useEngineStore((state) => isOtherMissing(state, calibration));
  if (goesOn) {
    return t('pages.project.calibration.step.first');
  }
  return follows ? t('pages.project.calibration.step.second') : undefined;
};

export type CalibrationLeavingWords = {
  label: string;
  skipLabel: string;
};

export type CalibrationLeaving = CalibrationLeavingWords & {
  end: CalibrationEnd;
  leave: (song: TakeSong) => void;
};

export const useCalibrationLeaving = (
  calibration: Calibration,
  prompt: CalibrationPrompt | undefined,
): CalibrationLeaving => {
  const { t } = useTranslation();
  const goesOn = useEngineStore((state) => isOtherMissing(state, calibration));
  const end = getCalibrationEnd(prompt, goesOn);
  const labels: Record<CalibrationEnd, string> = {
    next: t('pages.project.calibration.next'),
    start: t('pages.project.calibration.start'),
    done: t('pages.project.calibration.done'),
  };
  const skipLabel =
    end === 'start'
      ? t('pages.project.calibration.skipAndRecord')
      : t('pages.project.calibration.skip');

  return {
    end,
    label: labels[end],
    skipLabel,
    leave: (song) => {
      if (end === 'next' && prompt) {
        openOther(calibration, prompt, song);
      } else {
        void requestAskedTake(prompt, song);
      }
    },
  };
};
