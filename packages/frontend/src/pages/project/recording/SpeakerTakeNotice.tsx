import { Alert } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';

export const SpeakerTakeNotice: FC = () => {
  const { t } = useTranslation();
  const [closed, setClosed] = useState(false);

  if (closed) {
    return undefined;
  }
  return (
    <Alert
      severity='info'
      onClose={() => {
        setClosed(true);
      }}
    >
      {t('pages.project.take.speaker')}
    </Alert>
  );
};
