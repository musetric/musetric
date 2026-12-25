import { Button, Stack, Typography } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useTakeSong } from '../takeSong.js';
import { openVoiceCalibration } from '../voiceCalibration/openVoiceCalibration.js';
import { useVoiceNumber } from '../voiceCalibration/useVoiceNumber.js';

export type VoiceLevelRowProps = {
  projectId: number;
};

export const VoiceLevelRow: FC<VoiceLevelRowProps> = (props) => {
  const { projectId } = props;
  const { t } = useTranslation();
  const voiceLevel = useEngineStore((state) => state.voiceLevel);
  const number = useVoiceNumber();
  const recording = useEngineStore(isRecording);
  const timing = useEngineStore((state) => state.calibrating);
  const song = useTakeSong(projectId);

  return (
    <Stack sx={{ gap: 1 }}>
      <Typography variant='body2'>
        {t('pages.project.audioSettings.voiceLevel.title')}
      </Typography>
      <Typography variant='body2' sx={{ color: 'text.secondary' }}>
        {voiceLevel.set
          ? t('pages.project.audioSettings.voiceLevel.set', {
              number: number.text,
              meaning: number.meaning,
            })
          : t('pages.project.audioSettings.voiceLevel.unset')}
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
        onClick={() => {
          openVoiceCalibration('settings', song);
        }}
      >
        {voiceLevel.set
          ? t('pages.project.audioSettings.voiceLevel.redo')
          : t('pages.project.audioSettings.voiceLevel.open')}
      </Button>
    </Stack>
  );
};
