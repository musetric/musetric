import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import {
  alpha,
  Box,
  ButtonBase,
  Stack,
  type Theme,
  Typography,
} from '@mui/material';
import { type api } from '@musetric/api';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../app/router/routes.js';
import { windowEdge } from '../../../components/window/windowSizes.js';
import { chooseRecording } from '../loop/loopActions.js';
import { useProjectStore } from '../store.js';
import { useActivateRecording } from './recordingChange.js';
import {
  recordingCheckSize,
  recordingColumns,
  recordingGap,
  recordingRowHeight,
  recordingTextSize,
} from './recordingLayout.js';
import { RecordingNameField } from './RecordingNameField.js';
import { RecordingWave } from './RecordingWave.js';

export type RecordingRowProps = {
  recording: api.recording.Item;
  waveHeight: number;
};

export const RecordingRow: FC<RecordingRowProps> = (props) => {
  const { recording, waveHeight } = props;
  const { t } = useTranslation();
  const { projectId } = routes.project.useAssertMatch();
  const renaming = useProjectStore(
    (state) => state.renamingRecordingId === recording.id,
  );
  const activated = useActivateRecording(projectId);

  const rowSx = (theme: Theme) => ({
    display: 'grid',
    gridTemplateColumns: recordingColumns,
    columnGap: `${recordingGap}px`,
    alignItems: 'center',
    width: '100%',
    minHeight: recordingRowHeight,
    px: `${windowEdge}px`,
    boxSizing: 'border-box' as const,
    textAlign: 'left' as const,
    backgroundColor: recording.active
      ? alpha(theme.palette.primary.main, 0.08)
      : undefined,
  });

  const cells = (
    <>
      <Box sx={{ display: 'flex', color: 'primary.main' }}>
        {recording.active && (
          <CheckRoundedIcon sx={{ fontSize: recordingCheckSize }} />
        )}
      </Box>
      {renaming ? (
        <RecordingNameField recording={recording} />
      ) : (
        <Stack sx={{ minWidth: 0 }}>
          <Typography
            noWrap={recording.lost}
            sx={[
              { fontSize: recordingTextSize, lineHeight: 1.2 },
              !recording.lost && {
                display: '-webkit-box',
                WebkitBoxOrient: 'vertical',
                WebkitLineClamp: 2,
                overflow: 'hidden',
                overflowWrap: 'anywhere',
              },
            ]}
          >
            {recording.name}
          </Typography>
          {recording.lost && (
            <Typography variant='caption' noWrap sx={{ color: 'warning.main' }}>
              {t('pages.project.recording.lost')}
            </Typography>
          )}
        </Stack>
      )}
      <Box
        sx={{
          height: waveHeight,
          borderRadius: 1,
          overflow: 'hidden',
          bgcolor: 'background.default',
        }}
      >
        <RecordingWave
          recordingId={recording.id}
          active={recording.active}
          height={waveHeight}
        />
      </Box>
    </>
  );

  if (renaming) {
    return <Box sx={rowSx}>{cells}</Box>;
  }

  return (
    <ButtonBase
      aria-current={recording.active}
      onClick={() => {
        if (!recording.active) {
          chooseRecording(() => {
            activated.mutate(recording.id);
          }, recording.name);
        }
      }}
      sx={(theme) => ({
        ...rowSx(theme),
        '&:hover': {
          backgroundColor: recording.active
            ? alpha(theme.palette.primary.main, 0.12)
            : theme.palette.action.hover,
        },
      })}
    >
      {cells}
    </ButtonBase>
  );
};
