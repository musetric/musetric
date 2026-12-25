import { Box, Typography } from '@mui/material';
import { keyframes } from '@mui/material/styles';
import { isTryRunning } from '@musetric/engine';
import { type FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { oneLineScreen } from '../mix/rowLayout.js';

const wordMilliseconds = 1800;

const shake = keyframes`
  20%, 60% { transform: translateX(-7px); }
  40%, 80% { transform: translateX(7px); }
`;

export const LoopTryGuard: FC = () => {
  const { t } = useTranslation();
  const trying = useEngineStore(isTryRunning);
  const [presses, setPresses] = useState(0);

  useEffect(() => {
    if (presses === 0) {
      return undefined;
    }
    const timer = setTimeout(() => {
      setPresses(0);
    }, wordMilliseconds);
    return () => {
      clearTimeout(timer);
    };
  }, [presses]);

  if (!trying) {
    return undefined;
  }

  return (
    <Box
      data-control=''
      onPointerDown={() => {
        setPresses((count) => count + 1);
      }}
      sx={{
        position: 'absolute',
        inset: 0,
        zIndex: 3,
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
        pb: 2.5,
        [oneLineScreen]: {
          justifyContent: 'flex-end',
          alignItems: 'flex-start',
          p: 1,
        },
        touchAction: 'none',
      }}
    >
      {presses > 0 && (
        <Typography
          key={presses}
          role='status'
          sx={{
            px: 2,
            py: 1,
            borderRadius: 2.5,
            bgcolor: 'rgba(18, 18, 18, 0.9)',
            fontSize: 15,
            fontWeight: 500,
            animation: `${shake} 320ms ease-in-out`,
            '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
          }}
        >
          {t('pages.project.loop.tryGoesOn')}
        </Typography>
      )}
    </Box>
  );
};
