import { useTranslation } from 'react-i18next';

export type CorrectionTexts = {
  title: string;
  text: string;
  action: string;
};

export const useCorrectionTexts = (): ((
  addedDb: number,
) => CorrectionTexts) => {
  const { t, i18n } = useTranslation();

  return (addedDb) => {
    const value = new Intl.NumberFormat(i18n.language, {
      minimumFractionDigits: 1,
      maximumFractionDigits: 1,
    }).format(Math.abs(addedDb));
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
  };
};
