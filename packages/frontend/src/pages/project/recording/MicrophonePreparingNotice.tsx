import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type AwaitedStart, getAwaitedStart } from './awaitedStart.js';

export const MicrophonePreparingNotice: FC = () => {
  const { t } = useTranslation();
  const awaited = useEngineStore(getAwaitedStart);
  const texts: Record<AwaitedStart, string> = {
    song: t('pages.project.take.preparing.song'),
    recording: t('pages.project.take.preparing.recording'),
  };

  if (!awaited) {
    return undefined;
  }
  return <Alert severity='info'>{texts[awaited]}</Alert>;
};
