import RecordVoiceOverRoundedIcon from '@mui/icons-material/RecordVoiceOverRounded';
import { Box, CircularProgress, IconButton, Tooltip } from '@mui/material';
import { getActiveRecording, isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const RecordingVoiceButton: FC = () => {
  const { t } = useTranslation();
  const active = useEngineStore(getActiveRecording);
  const recording = useEngineStore(isRecording);
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const voice = active?.voice ?? 'none';
  if (voice === 'none') {
    return undefined;
  }
  const name = active?.name ?? '';
  const shown = voice === 'voice';
  const working = voice === 'working';
  const labels = {
    cleaned: t('pages.project.player.controls.voiceTake', { name }),
    voice: t('pages.project.player.controls.voiceTakeBack', { name }),
    working: t('pages.project.player.controls.voiceTakeWorking', { name }),
  };
  const label = labels[voice];

  return (
    <Tooltip title={label}>
      <Box component='span'>
        <IconButton
          aria-label={label}
          aria-pressed={shown}
          color={shown ? 'primary' : 'default'}
          disabled={recording || realtimeFailed || working}
          onClick={() => {
            engine.project.sendRecordingVoice(!shown);
          }}
        >
          {working ? (
            <CircularProgress size={24} color='inherit' />
          ) : (
            <RecordVoiceOverRoundedIcon />
          )}
        </IconButton>
      </Box>
    </Tooltip>
  );
};
