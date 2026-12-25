import { Stack, Typography } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { TimingRow } from './TimingRow.js';
import { VoiceLevelRow } from './VoiceLevelRow.js';

export type CalibrationRowsProps = {
  projectId: number;
};

export const CalibrationRows: FC<CalibrationRowsProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const recording = useEngineStore(isRecording);
  const calibrating = useEngineStore((state) => state.calibrating);
  const disabled = recording || calibrating;

  return (
    <Stack sx={{ gap: 1 }}>
      <TimingRow disabled={disabled} />
      <VoiceLevelRow projectId={projectId} disabled={disabled} />
      {recording && (
        <Typography variant='caption' sx={{ color: 'text.secondary' }}>
          {t('pages.project.audioSettings.deviceLocked')}
        </Typography>
      )}
    </Stack>
  );
};
