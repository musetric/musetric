import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useProjectStore } from '../store.js';

export const LoopKeepFailedNotice: FC = () => {
  const { t } = useTranslation();
  const setLoopLeaving = useProjectStore((state) => state.setLoopLeaving);

  return (
    <Alert
      severity='error'
      onClose={() => {
        setLoopLeaving(undefined);
      }}
    >
      {t('pages.project.loop.insertFailed')}
    </Alert>
  );
};
