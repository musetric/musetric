import { Box } from '@mui/material';
import { type FC } from 'react';
import { toShare } from './barParts.js';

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
        top: 'calc(50% - 9px)',
        width: 18,
        height: 18,
        ml: '-9px',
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
