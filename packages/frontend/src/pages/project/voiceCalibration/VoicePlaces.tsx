import { Box, Stack } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { lowFrame } from '../calibration/frameSizes.js';

export type VoicePlacesProps = {
  picture: ReactNode;
  children: ReactNode;
};

export const VoicePlaces: FC<VoicePlacesProps> = (props) => {
  const { picture, children } = props;
  return (
    <Stack sx={{ height: '100%', minHeight: 0 }}>
      <Box
        sx={{
          flex: 'none',
          height: { xs: 128, sm: 170 },
          [lowFrame]: { height: 'clamp(96px, 100dvh - 224px, 116px)' },
        }}
      >
        {picture}
      </Box>
      <Stack
        sx={{
          flex: '1 1 0',
          minHeight: 0,
          gap: { xs: 1, sm: 2.5 },
          pt: 3,
          alignItems: 'center',
          justifyContent: 'space-between',
          '& > .MuiButton-text': { flex: 'none', color: 'primary.main' },
          [lowFrame]: { gap: 1, pt: 1.5 },
        }}
      >
        {children}
      </Stack>
    </Stack>
  );
};
