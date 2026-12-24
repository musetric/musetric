import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../engine/useEngineStore.js';

export const SongGoneNotice: FC = () => {
  const { t } = useTranslation();
  const gone = useEngineStore((state) => state.realtimeNotice === 'gone');

  if (!gone) {
    return undefined;
  }
  return <Alert severity='error'>{t('pages.project.realtime.gone')}</Alert>;
};
