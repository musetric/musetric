import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../store.js';

export const TakeBackgroundNotice: FC = () => {
  const { t } = useTranslation();
  const setTakeEndedInBackground = useProjectStore(
    (state) => state.setTakeEndedInBackground,
  );

  return (
    <Alert
      severity='warning'
      onClose={() => {
        setTakeEndedInBackground(false);
      }}
    >
      {t('pages.project.take.background')}
    </Alert>
  );
};
