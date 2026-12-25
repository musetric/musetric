import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import { Box, Stack, Typography } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { readBootFailure } from '../../../app/bootFailure.js';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { leaveLoop } from '../loop/loopActions.js';
import { PictureButton } from './PictureButton.js';

const loadAnew = () => {
  window.location.reload();
};

export const PictureLost: FC = () => {
  const { t } = useTranslation();
  const taking = useEngineStore((state) => state.take !== 'none');
  const [unavailable, setUnavailable] = useState(false);

  const reload = async () => {
    if ((await readBootFailure()) === 'noWebGpu') {
      setUnavailable(true);
      return;
    }
    const { take, range } = engine.store.get();
    if (take !== 'none') {
      return;
    }
    if (range) {
      await leaveLoop({ kind: 'reload', go: loadAnew });
    } else {
      loadAnew();
    }
  };

  return (
    <Stack
      sx={{
        position: 'absolute',
        inset: 0,
        zIndex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 1,
        pointerEvents: 'none',
      }}
    >
      <Box
        sx={{
          maxWidth: 280,
          borderRadius: 2,
          bgcolor: 'background.default',
          px: 2,
          py: 1,
          textAlign: 'center',
        }}
      >
        <Typography variant='body2'>
          {unavailable
            ? t('pages.project.picture.unavailable')
            : t('pages.project.picture.stopped')}
        </Typography>
        {!taking && !unavailable && (
          <Typography variant='body2' sx={{ color: 'text.secondary' }}>
            {t('pages.project.picture.reloadHint')}
          </Typography>
        )}
      </Box>
      <PictureButton
        shown={!taking}
        icon={<RefreshRoundedIcon />}
        label={t('pages.project.picture.reload')}
        onClick={() => {
          void reload();
        }}
      />
    </Stack>
  );
};
