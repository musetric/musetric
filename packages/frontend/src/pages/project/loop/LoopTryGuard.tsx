import { Box, Typography } from '@mui/material';
import { isTryWriting } from '@musetric/engine';
import { type FC, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineClock } from '../../../engine/enginePosition.js';

const wordMilliseconds = 1800;

export const LoopTryGuard: FC = () => {
  const { t } = useTranslation();
  const singing = useEngineClock((clock, state) => isTryWriting(state, clock));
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

  if (!singing) {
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
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'flex-end',
        pb: 2.5,
        touchAction: 'none',
      }}
    >
      {presses > 0 && (
        <Typography
          role='status'
          sx={{
            px: 2,
            py: 1,
            borderRadius: 2.5,
            bgcolor: 'rgba(18, 18, 18, 0.9)',
            fontSize: 15,
            fontWeight: 500,
          }}
        >
          {t('pages.project.loop.tryGoesOn')}
        </Typography>
      )}
    </Box>
  );
};
