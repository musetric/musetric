import { Alert } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const TakeLostNotice: FC = () => {
  const { t, i18n } = useTranslation();
  const [closed, setClosed] = useState(false);
  const seconds = useEngineStore((state) => state.takeLostSeconds);

  if (closed) {
    return undefined;
  }
  return (
    <Alert
      severity='warning'
      onClose={() => {
        setClosed(true);
      }}
    >
      {t('pages.project.take.lost', {
        seconds: new Intl.NumberFormat(i18n.language, {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
          maximumSignificantDigits: 2,
          roundingPriority: 'morePrecision',
        }).format(seconds),
      })}
    </Alert>
  );
};
