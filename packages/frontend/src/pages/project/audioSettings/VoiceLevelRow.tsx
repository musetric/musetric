import { Button, Stack, Typography } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { signedDb } from './signedDb.js';
import { VoiceLevelDialog } from './VoiceLevelDialog.js';

export const VoiceLevelRow: FC = () => {
  const { t } = useTranslation();
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const recording = useEngineStore(isRecording);
  const timing = useEngineStore((state) => state.calibrating);
  const [open, setOpen] = useState(false);
  const value = signedDb(voiceLevel.gainDb);

  return (
    <Stack sx={{ gap: 1 }}>
      <Typography variant='body2'>
        {t('pages.project.audioSettings.voiceLevel.title')}
      </Typography>
      <Typography variant='body2' sx={{ color: 'text.secondary' }}>
        {voiceLevel.set
          ? t('pages.project.audioSettings.voiceLevel.set', { value })
          : t('pages.project.audioSettings.voiceLevel.unset', { value })}
      </Typography>
      {voiceLevel.refused && (
        <Typography variant='body2' sx={{ color: 'warning.main' }}>
          {t('pages.project.audioSettings.voiceLevel.speaker')}
        </Typography>
      )}
      {voiceLevel.songReachesMicrophone && !voiceLevel.refused && (
        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
          {t('pages.project.audioSettings.voiceLevel.speakerTakenOut')}
        </Typography>
      )}
      <Button
        variant={voiceLevel.set ? 'outlined' : 'contained'}
        disabled={
          !engine.supports('recording') ||
          recording ||
          timing ||
          voiceLevel.refused
        }
        onClick={() => setOpen(true)}
      >
        {voiceLevel.set
          ? t('pages.project.audioSettings.voiceLevel.redo')
          : t('pages.project.audioSettings.voiceLevel.open')}
      </Button>
      <VoiceLevelDialog open={open} onClose={() => setOpen(false)} />
    </Stack>
  );
};
