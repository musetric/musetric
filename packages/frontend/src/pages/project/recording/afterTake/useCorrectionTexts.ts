import { useTranslation } from 'react-i18next';

export type CorrectionTexts = {
  title: string;
  text: string;
  action: string;
};

export const useCorrectionTexts = () => {
  const { t, i18n } = useTranslation();
  const format = (db: number) =>
    new Intl.NumberFormat(i18n.language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(Math.abs(db));

  return {
    offer: (addedDb: number): CorrectionTexts => {
      const value = format(addedDb);
      return addedDb > 0
        ? {
            title: t('pages.project.take.loudness.quiet.title', { value }),
            text: t('pages.project.take.correction.raise.text'),
            action: t('pages.project.take.correction.raise.action'),
          }
        : {
            title: t('pages.project.take.loudness.loud.title', { value }),
            text: t('pages.project.take.correction.lower.text'),
            action: t('pages.project.take.correction.lower.action'),
          };
    },
    done: (addedDb: number): CorrectionTexts => {
      const value = format(addedDb);
      return {
        title:
          addedDb > 0
            ? t('pages.project.take.correction.raised', { value })
            : t('pages.project.take.correction.lowered', { value }),
        text: t('pages.project.take.correction.text'),
        action: t('pages.project.take.correction.undo'),
      };
    },
  };
};
