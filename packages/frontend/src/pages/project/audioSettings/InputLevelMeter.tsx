import { Box, LinearProgress, Stack, Typography } from '@mui/material';
import { usualSingingMeterLevel } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';

export const InputLevelMeter: FC = () => {
  const { t } = useTranslation();
  const level = useEngineStore((state) => state.inputLevel);

  return (
    <Stack sx={{ gap: 1 }}>
      <Typography variant='body2'>
        {t('pages.project.audioSettings.level')}
      </Typography>
      <Box sx={{ position: 'relative' }}>
        <LinearProgress variant='determinate' value={level * 100} />
        <Box
          aria-hidden
          sx={{
            position: 'absolute',
            top: -3,
            bottom: -3,
            left: `${usualSingingMeterLevel * 100}%`,
            width: 2,
            bgcolor: 'text.primary',
          }}
        />
      </Box>
      <Typography variant='caption' sx={{ color: 'text.secondary' }}>
        {t('pages.project.audioSettings.levelMark')}
      </Typography>
    </Stack>
  );
};
