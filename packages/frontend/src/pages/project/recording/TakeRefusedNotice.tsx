import { Alert } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const TakeRefusedNotice: FC = () => {
  const { t } = useTranslation();
  const [closed, setClosed] = useState(false);
  const reason = useEngineStore((state) => state.takeRefusal);
  const blocked = useEngineStore(
    (state) => state.microphoneAccess.status === 'blocked',
  );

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
      {reason === 'busy' && t('pages.project.take.refused.busy')}
      {reason === 'held' && t('pages.project.take.refused.held')}
      {reason === 'failed' && t('pages.project.take.refused.failed')}
      {reason === 'ended' && t('pages.project.take.refused.ended')}
      {reason === 'gone' && t('pages.project.take.refused.gone')}
      {reason === 'microphone' &&
        (blocked
          ? t('pages.project.take.refused.access')
          : t('pages.project.take.refused.microphone'))}
      {reason === 'output' && t('pages.project.take.refused.output')}
      {reason === 'stopped' && t('pages.project.take.refused.stopped')}
      {reason === 'unstarted' && t('pages.project.take.refused.unstarted')}
    </Alert>
  );
};
