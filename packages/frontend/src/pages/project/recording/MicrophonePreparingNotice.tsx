import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const MicrophonePreparingNotice: FC = () => {
  const { t } = useTranslation();
  const preparing = useEngineStore(
    (state) => state.microphonePreparing && state.transport.recording,
  );

  if (!preparing) {
    return undefined;
  }
  return <Alert severity='info'>{t('pages.project.take.preparing')}</Alert>;
};
