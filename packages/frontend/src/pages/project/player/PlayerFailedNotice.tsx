import { Alert } from '@mui/material';
import { isPlaying, isRecording } from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const PlayerFailedNotice: FC = () => {
  const { t } = useTranslation();
  const [closed, setClosed] = useState(false);
  const starting = useEngineStore(
    (state) => isPlaying(state) || isRecording(state),
  );

  if (closed || starting) {
    return undefined;
  }
  return (
    <Alert
      severity='error'
      onClose={() => {
        setClosed(true);
      }}
    >
      {t('pages.project.player.failed')}
    </Alert>
  );
};
