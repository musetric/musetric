import { Box, Stack, type Theme } from '@mui/material';
import { type FC } from 'react';
import { MetronomeToggleButton } from '../buttons/MetronomeToggleButton.js';
import { PlaybackControlsButton } from '../buttons/PlaybackControlsButton.js';
import { TempoButton } from '../buttons/TempoButton.js';
import { TransposeButton } from '../buttons/TransposeButton.js';
import { DetailsViewToggle } from '../buttons/viewToggle/DetailsViewToggle.js';
import { SpectrogramViewToggle } from '../buttons/viewToggle/SpectrogramViewToggle.js';
import { LoopButton } from '../loop/LoopButton.js';
import { LoopCountOverMicrophone } from '../loop/LoopCount.js';
import { LoopTries } from '../loop/LoopTries.js';
import { MixButton } from '../mix/MixButton.js';
import { PlayerProgress } from './PlayerProgress.js';

const desktopAreas =
  '"details . click mix transport key tempo loop spectrogram"';

const desktopColumns = 'auto 1fr auto auto auto auto auto 1fr auto';

const singleRowMinWidth = 720;

const phoneRowSx = (theme: Theme) => ({
  display: 'flex',
  flexDirection: 'row',
  alignItems: 'center',
  justifyContent: 'space-between',
  columnGap: 1,
  [theme.breakpoints.up(singleRowMinWidth)]: {
    display: 'contents',
    '& .MuiToggleButton-root': { minWidth: 68 },
  },
});

export const PlaybackPanel: FC = () => (
  <Stack sx={{ width: '100%', position: 'relative' }}>
    <LoopCountOverMicrophone />
    <LoopTries />
    <PlayerProgress />
    <Box
      sx={(theme) => ({
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        rowGap: 1,
        columnGap: 1,
        [theme.breakpoints.up(singleRowMinWidth)]: {
          display: 'grid',
          alignItems: 'center',
          gridTemplateAreas: desktopAreas,
          gridTemplateColumns: desktopColumns,
        },
      })}
    >
      <Box sx={phoneRowSx}>
        <Box sx={{ gridArea: 'details', flex: '0 1 148px', minWidth: 0 }}>
          <DetailsViewToggle />
        </Box>
        <Box sx={{ gridArea: 'loop', justifySelf: 'end' }}>
          <LoopButton />
        </Box>
        <Box sx={{ gridArea: 'spectrogram', flex: '0 1 148px', minWidth: 0 }}>
          <SpectrogramViewToggle />
        </Box>
      </Box>
      <Box sx={phoneRowSx}>
        <Box sx={{ gridArea: 'click' }}>
          <MetronomeToggleButton />
        </Box>
        <Box sx={{ gridArea: 'mix' }}>
          <MixButton />
        </Box>
        <Box sx={{ gridArea: 'transport', flex: '0 1 128px', minWidth: 0 }}>
          <PlaybackControlsButton />
        </Box>
        <Box sx={{ gridArea: 'key' }}>
          <TransposeButton />
        </Box>
        <Box sx={{ gridArea: 'tempo' }}>
          <TempoButton />
        </Box>
      </Box>
    </Box>
  </Stack>
);
