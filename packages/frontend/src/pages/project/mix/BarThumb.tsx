import { Box } from '@mui/material';
import { type FC } from 'react';
import { thumbSize, toShare } from './barParts.js';

export type BarThumbProps = {
  place: number;
  color: string;
  held: boolean;
};

export const BarThumb: FC<BarThumbProps> = (props) => {
  const { place, color, held } = props;

  return (
    <Box
      style={{ left: toShare(place) }}
      sx={{
        position: 'absolute',
        top: `calc(50% - ${thumbSize / 2}px)`,
        width: thumbSize,
        height: thumbSize,
        ml: `-${thumbSize / 2}px`,
        borderRadius: '50%',
        bgcolor: color,
        color,
        boxShadow: held
          ? '0 0 0 10px color-mix(in srgb, currentColor 16%, transparent)'
          : undefined,
      }}
    />
  );
};
