import { useTranslation } from 'react-i18next';
import { type CalibrationMessage } from './CalibrationFrame.js';
import { type SungTakeState } from './useSungTake.js';

export const useSungTakeMessages = (
  headphones: boolean,
): Record<SungTakeState, CalibrationMessage> => {
  const { t } = useTranslation();
  const found = headphones
    ? t('pages.project.calibration.take.found.headphones')
    : t('pages.project.calibration.take.found.output');
  return {
    later: {
      headline: found,
      body: headphones
        ? t('pages.project.calibration.take.later.headphones')
        : t('pages.project.calibration.take.later.output'),
      color: 'success.main',
    },
    earlier: {
      headline: found,
      body: headphones
        ? t('pages.project.calibration.take.earlier.headphones')
        : t('pages.project.calibration.take.earlier.output'),
      color: 'success.main',
    },
    same: {
      headline: headphones
        ? t('pages.project.calibration.take.same.headphones')
        : t('pages.project.calibration.take.same.output'),
      body: t('pages.project.calibration.take.same.text'),
      color: 'success.main',
    },
    stuck: {
      headline: t('pages.project.calibration.take.stuck.title'),
      body: t('pages.project.calibration.take.stuck.text'),
      color: 'warning.main',
    },
  };
};
