import { Box } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC } from 'react';
import { fullMarkPlace, toShare } from './barParts.js';

const strike = keyframes`
  0%, 60% { background-color: white; }
`;

export type FullMarkProps = {
  struck?: boolean;
};

export const FullMark: FC<FullMarkProps> = (props) => {
  const { struck = false } = props;

  return (
    <Box
      sx={{
        position: 'absolute',
        top: 'calc(50% - 12px)',
        left: toShare(fullMarkPlace),
        width: 2,
        height: 24,
        ml: '-1px',
        borderRadius: 0.25,
        bgcolor: 'text.disabled',
        animation: struck ? `${strike} 300ms` : undefined,
      }}
    />
  );
};
