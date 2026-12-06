import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../engine/useEngineStore.js';

export const RealtimeNotice: FC = () => {
  const { t } = useTranslation();
  const notice = useEngineStore((state) => state.realtimeNotice);

  if (notice === 'unsteady') {
    return (
      <Alert severity='warning'>{t('pages.project.realtime.unsteady')}</Alert>
    );
  }
  if (notice === 'lost') {
    return <Alert severity='error'>{t('pages.project.realtime.error')}</Alert>;
  }
  if (notice === 'restored') {
    return (
      <Alert severity='success'>{t('pages.project.realtime.restored')}</Alert>
    );
  }
  if (notice === 'cut') {
    return <Alert severity='warning'>{t('pages.project.realtime.cut')}</Alert>;
  }
  return undefined;
};
