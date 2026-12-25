import MicIcon from '@mui/icons-material/Mic';
import { Box, CircularProgress } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { singingSeconds } from '@musetric/engine';
import { type FC } from 'react';

const ringSize = 120;
const ringThickness = 2;

const fill = keyframes`
  from { stroke-dashoffset: 126px; }
  to { stroke-dashoffset: 0; }
`;

export type SingAlongRingProps = {
  singing: boolean;
};

export const SingAlongRing: FC<SingAlongRingProps> = (props) => {
  const { singing } = props;
  return (
    <Box
      sx={{
        position: 'relative',
        display: 'grid',
        placeItems: 'center',
        width: ringSize,
        height: ringSize,
        '& .MuiCircularProgress-root': { position: 'absolute' },
      }}
    >
      <CircularProgress
        variant='determinate'
        value={100}
        size={ringSize}
        thickness={ringThickness}
        aria-hidden
        sx={{ color: 'action.selected' }}
      />
      {singing && (
        <CircularProgress
          variant='determinate'
          value={100}
          size={ringSize}
          thickness={ringThickness}
          sx={{
            color: 'primary.main',
            '& circle': {
              animation: `${fill} ${singingSeconds}s linear`,
              transition: 'none',
            },
          }}
        />
      )}
      <Box
        sx={{
          display: 'grid',
          placeItems: 'center',
          width: 84,
          height: 84,
          borderRadius: '50%',
          bgcolor: 'action.hover',
        }}
      >
        <MicIcon sx={{ fontSize: 44 }} />
      </Box>
    </Box>
  );
};
