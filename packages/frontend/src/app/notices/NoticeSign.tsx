import { Box, CircularProgress } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { type FC } from 'react';
import { getSignSurface } from '../theme/noticeLook.js';
import { getTint, type Notice } from './notice.js';

const ringLength = 107;

const run = keyframes`
  to { stroke-dashoffset: ${ringLength}; }
`;

export type NoticeSignProps = {
  notice: Notice;
  size: number;
  lifeMs?: number;
};

export const NoticeSign: FC<NoticeSignProps> = (props) => {
  const { notice, size, lifeMs } = props;
  const { Icon, busy } = notice;
  const tint = getTint(notice);

  return (
    <Box
      component='span'
      sx={{
        position: 'relative',
        display: 'grid',
        placeItems: 'center',
        flexShrink: 0,
        width: size,
        height: size,
        borderRadius: '50%',
        color: tint,
        backgroundColor: getSignSurface(tint),
      }}
    >
      <Icon sx={{ fontSize: 20 }} />
      {busy && (
        <CircularProgress
          aria-hidden
          color='inherit'
          size={size}
          thickness={2.4}
          sx={{ position: 'absolute', inset: 0 }}
        />
      )}
      {lifeMs !== undefined && (
        <Box
          component='svg'
          viewBox='0 0 36 36'
          aria-hidden
          sx={{
            position: 'absolute',
            inset: 0,
            transform: 'rotate(-90deg)',
            '& circle': {
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 2,
              strokeDasharray: ringLength,
              animation: `${run} ${lifeMs}ms linear forwards`,
            },
          }}
        >
          <circle cx='18' cy='18' r='17' />
        </Box>
      )}
    </Box>
  );
};
