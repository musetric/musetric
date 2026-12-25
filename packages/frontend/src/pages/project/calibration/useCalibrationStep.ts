import { useTranslation } from 'react-i18next';
import {
  type CalibrationPrompt,
  getAskedTake,
  useProjectStore,
} from '../store.js';

export const useCalibrationStep = (
  prompt: CalibrationPrompt | undefined,
): string | undefined => {
  const { t } = useTranslation();
  const step = useProjectStore((state) => state.calibrationStep);
  if (!getAskedTake(prompt) || step === 'only') {
    return undefined;
  }
  return step === 'first'
    ? t('pages.project.calibration.step.first')
    : t('pages.project.calibration.step.second');
};
