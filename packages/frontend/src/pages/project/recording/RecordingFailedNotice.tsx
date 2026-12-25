import { Alert } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export const RecordingFailedNotice: FC = () => {
  const { t } = useTranslation();
  const failure = useProjectStore((state) => state.recordingFailure);
  const setFailure = useProjectStore((state) => state.setRecordingFailure);
  const made = useEngineStore((state) => failure?.isMade(state.recordings));

  if (!failure || made) {
    return undefined;
  }
  const words = {
    create: t('pages.project.recording.createFailed'),
    activate: t('pages.project.recording.activateFailed'),
    rename: t('pages.project.recording.nameFailed'),
    remove: t('pages.project.recording.deleteFailed'),
  };
  return (
    <Alert
      severity='error'
      onClose={() => {
        setFailure(undefined);
      }}
    >
      {words[failure.change]}
    </Alert>
  );
};
