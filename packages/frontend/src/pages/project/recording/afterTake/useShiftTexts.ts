import { useTranslation } from 'react-i18next';
import { type TakeWord } from './takeWord.js';

type ShiftWord = Extract<TakeWord, { kind: 'shift' }>;

export const useShiftTexts = () => {
  const { t } = useTranslation();
  return (word: ShiftWord) => {
    const late = word.lateSeconds > 0;
    const value = Math.round(Math.abs(word.lateSeconds) * 1000);
    if (word.calibrated) {
      return {
        title: late
          ? t('pages.project.take.shift.after.title', { value })
          : t('pages.project.take.shift.before.title', { value }),
        text: late
          ? t('pages.project.take.shift.after.text')
          : t('pages.project.take.shift.before.text'),
        action: t('pages.project.take.shift.check'),
        short: t('pages.project.take.shift.checkShort'),
      };
    }
    return {
      title: late
        ? t('pages.project.take.shift.late.title', { value })
        : t('pages.project.take.shift.early.title', { value }),
      text: late
        ? t('pages.project.take.shift.late.text')
        : t('pages.project.take.shift.early.text'),
      action: t('pages.project.take.shift.calibrate'),
      short: t('pages.project.audioSettings.voiceLevel.open'),
    };
  };
};
