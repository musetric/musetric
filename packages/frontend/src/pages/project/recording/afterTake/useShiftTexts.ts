import { useTranslation } from 'react-i18next';
import { type TakeWord } from './takeWord.js';

type ShiftWord = Extract<TakeWord, { kind: 'shift' }>;

export const useShiftTexts = () => {
  const { t, i18n } = useTranslation();
  return (word: ShiftWord) => {
    const late = word.lateSeconds > 0;
    const seconds = new Intl.NumberFormat(i18n.language, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Math.abs(word.lateSeconds));
    if (word.calibrated) {
      return {
        title: late
          ? t('pages.project.take.shift.after.title', { seconds })
          : t('pages.project.take.shift.before.title', { seconds }),
        text: t('pages.project.take.shift.own'),
        action: t('pages.project.take.shift.check'),
      };
    }
    return {
      title: late
        ? t('pages.project.take.shift.late.title', { seconds })
        : t('pages.project.take.shift.early.title', { seconds }),
      text: late
        ? t('pages.project.take.shift.late.text')
        : t('pages.project.take.shift.early.text'),
      action: t('pages.project.take.shift.calibrate'),
    };
  };
};
