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
import { openOther, startAskedTake } from './takeActions.js';

export const useCalibrationStep = (
  calibration: Calibration,
): string | undefined => {
  const { t } = useTranslation();
  const follows = useProjectStore((state) => state.calibrationFollows);
  const goesOn = useEngineStore((state) => isOtherMissing(state, calibration));
  if (follows) {
    return t('pages.project.calibration.step.second');
  }
  return goesOn ? t('pages.project.calibration.step.first') : undefined;
};

export type CalibrationLeaving = {
  end: CalibrationEnd;
  label: string;
  leave: (song: TakeSong) => void;
};

export const useCalibrationLeaving = (
  calibration: Calibration,
  prompt: CalibrationPrompt | undefined,
): CalibrationLeaving => {
  const { t } = useTranslation();
  const follows = useProjectStore((state) => state.calibrationFollows);
  const otherMissing = useEngineStore((state) =>
    isOtherMissing(state, calibration),
  );
  const end = getCalibrationEnd(prompt, otherMissing && !follows);
  const labels: Record<CalibrationEnd, string> = {
    next: t('pages.project.calibration.next'),
    start: t('pages.project.calibration.start'),
    done: t('pages.project.calibration.done'),
  };

  return {
    end,
    label: labels[end],
    leave: (song) => {
      if (end === 'next' && prompt) {
        openOther(calibration, prompt, song);
      } else {
        startAskedTake(prompt, song);
      }
    },
  };
};
