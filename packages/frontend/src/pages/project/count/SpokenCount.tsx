import { Box } from '@mui/material';
import { type FC } from 'react';
import { type RunUp } from './runUp.js';
import { useRunUpFigure } from './useRunUpFigure.js';

export type SpokenCountProps = {
  runUp: RunUp;
};

export const SpokenCount: FC<SpokenCountProps> = (props) => {
  const { runUp } = props;
  const figure = useRunUpFigure(runUp);

  return (
    <Box
      role='timer'
      aria-live='assertive'
      sx={{
        position: 'absolute',
        width: '1px',
        height: '1px',
        overflow: 'hidden',
        clipPath: 'inset(50%)',
      }}
    >
      {figure}
    </Box>
  );
};
