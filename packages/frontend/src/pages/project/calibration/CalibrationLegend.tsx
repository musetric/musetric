import { Box, Typography } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { playedColor } from './waves.js';

export const CalibrationLegend: FC = () => {
  const { t } = useTranslation();
  const waves = [
    {
      label: t('pages.project.calibration.waves.played'),
      color: playedColor,
    },
    {
      label: t('pages.project.calibration.waves.heard'),
      color: 'primary.main',
    },
  ];
  return waves.map((wave) => (
    <Typography
      key={wave.label}
      variant='caption'
      noWrap
      sx={{
        display: 'flex',
        alignItems: 'center',
        gap: 1.5,
        color: 'text.secondary',
      }}
    >
      <Box
        component='span'
        sx={{ width: 10, height: 10, borderRadius: 0.5, bgcolor: wave.color }}
      />
      {wave.label}
    </Typography>
  ));
};
