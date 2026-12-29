import { Box } from '@mui/material';
import { type FC } from 'react';
import { thumbSize, toShare } from './barParts.js';

const half = 'color-mix(in srgb, currentColor 50%, transparent)';

export type BarThumbProps = {
  place: number;
  color: string;
  held: boolean;
  dim?: boolean;
};

export const BarThumb: FC<BarThumbProps> = (props) => {
  const { place, color, held, dim = false } = props;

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
        color,
        bgcolor: dim ? 'grey.700' : 'currentColor',
        backgroundImage: dim ? `linear-gradient(${half}, ${half})` : undefined,
        boxShadow: held
          ? '0 0 0 10px color-mix(in srgb, currentColor 16%, transparent)'
          : undefined,
      }}
    />
  );
};
