import { Box, Typography } from '@mui/material';
import { type FC } from 'react';
import { playedColor } from './waves.js';

export type CalibrationLegendProps = {
  gray: string;
  blue: string;
};

export const CalibrationLegend: FC<CalibrationLegendProps> = (props) => {
  const { gray, blue } = props;
  const waves = [
    { label: gray, color: playedColor },
    { label: blue, color: 'primary.main' },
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
