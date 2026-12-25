import { Alert } from '@mui/material';
import { getActiveRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export const RecordingFailedNotice: FC = () => {
  const { t } = useTranslation();
  const activeId = useEngineStore((state) => getActiveRecording(state)?.id);
  const failure = useProjectStore((state) => state.recordingFailure);
  const setFailure = useProjectStore((state) => state.setRecordingFailure);

  if (!failure || (activeId !== undefined && failure.isMade(activeId))) {
    return undefined;
  }
  return (
    <Alert
      severity='error'
      onClose={() => {
        setFailure(undefined);
      }}
    >
      {failure.change === 'create'
        ? t('pages.project.recording.createFailed')
        : t('pages.project.recording.activateFailed')}
    </Alert>
  );
};
