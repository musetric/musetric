import PianoOutlinedIcon from '@mui/icons-material/PianoOutlined';
import { Box, Stack, ToggleButton, Typography } from '@mui/material';
import { isTryRunning } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { useProjectStore } from '../store.js';

export const ChordsToggleButton: FC = () => {
  const { t } = useTranslation();
  const chordsOpen = useProjectStore((state) => state.chordsOpen);
  const trying = useEngineStore(isTryRunning);
  const setChordsOpen = useProjectStore((state) => state.setChordsOpen);

  return (
    <Box
      sx={{ display: 'flex', borderRadius: 1, bgcolor: 'background.default' }}
    >
      <ToggleButton
        size='small'
        color='primary'
        value='chords'
        selected={chordsOpen}
        disabled={trying}
        sx={{
          py: 0,
          px: 1.5,
          '@media (any-pointer: coarse)': {
            '&::after': {
              content: '""',
              position: 'absolute',
              inset: '-10px 0',
            },
          },
        }}
        onClick={() => {
          setChordsOpen(!chordsOpen);
        }}
      >
        <Stack direction='row' sx={{ alignItems: 'center', gap: 1 }}>
          <PianoOutlinedIcon sx={{ fontSize: 14 }} />
          <Typography
            variant='caption'
            sx={{ lineHeight: 1, textTransform: 'none' }}
          >
            {t('pages.project.chords.title')}
          </Typography>
        </Stack>
      </ToggleButton>
    </Box>
  );
};
