import { Alert } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const TakeLostNotice: FC = () => {
  const { t } = useTranslation();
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
      {t('pages.project.take.lost', { seconds: seconds.toFixed(2) })}
    </Alert>
  );
};
