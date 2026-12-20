import RedoRoundedIcon from '@mui/icons-material/RedoRounded';
import UndoRoundedIcon from '@mui/icons-material/UndoRounded';
import { Box, IconButton, Stack, Tooltip } from '@mui/material';
import { getActiveRecording, isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { RecordingVoiceButton } from './RecordingVoiceButton.js';

export const RecordingHistoryButtons: FC = () => {
  const { t } = useTranslation();
  const active = useEngineStore(getActiveRecording);
  const recording = useEngineStore(isRecording);
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const locked = recording || realtimeFailed;
  const name = active?.name ?? '';
  const undoLabel = t('pages.project.player.controls.undoTake', { name });
  const redoLabel = t('pages.project.player.controls.redoTake', { name });

  return (
    <Stack direction='row'>
      <Tooltip title={undoLabel}>
        <Box component='span'>
          <IconButton
            aria-label={undoLabel}
            disabled={locked || !active?.canUndo}
            onClick={() => {
              engine.project.sendRecordingUndo();
            }}
          >
            <UndoRoundedIcon />
          </IconButton>
        </Box>
      </Tooltip>
      <Tooltip title={redoLabel}>
        <Box component='span'>
          <IconButton
            aria-label={redoLabel}
            disabled={locked || !active?.canRedo}
            onClick={() => {
              engine.project.sendRecordingRedo();
            }}
          >
            <RedoRoundedIcon />
          </IconButton>
        </Box>
      </Tooltip>
      <RecordingVoiceButton />
    </Stack>
  );
};
