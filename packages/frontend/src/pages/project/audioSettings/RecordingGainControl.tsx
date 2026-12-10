import { Slider, Stack, Typography } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { playCrossedTick } from '../haptics.js';

export const RecordingGainControl: FC = () => {
  const { t } = useTranslation();
  const recordingGain = useEngineStore((state) => state.recordingGain);

  return (
    <Stack sx={{ gap: 1 }}>
      <Typography id='recording-gain' variant='body2'>
        {t('pages.project.audioSettings.gain', {
          value: Math.round(recordingGain * 100),
        })}
      </Typography>
      <Slider
        aria-labelledby='recording-gain'
        min={0}
        max={200}
        step={5}
        value={Math.round(recordingGain * 100)}
        onChange={(_, value) => {
          if (Array.isArray(value)) {
            return;
          }
          playCrossedTick(
            Math.round(recordingGain * 100),
            value,
            5,
            (tick) => tick === 100,
          );
          engine.player.setRecordingGain(value / 100);
        }}
      />
    </Stack>
  );
};
