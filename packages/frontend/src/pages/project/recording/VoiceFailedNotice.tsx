import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';

export const VoiceFailedNotice: FC = () => {
  const { t } = useTranslation();

  return (
    <Alert
      severity='warning'
      onClose={() => {
        engine.project.forgetVoiceFailure();
      }}
    >
      {t('pages.project.take.voiceFailed')}
    </Alert>
  );
};
