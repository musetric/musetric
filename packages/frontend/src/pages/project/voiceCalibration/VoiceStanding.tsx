import { Stack, Typography } from '@mui/material';
import { type FC } from 'react';

export type VoiceStandingProps = {
  standing: string;
  number: string;
};

export const VoiceStanding: FC<VoiceStandingProps> = (props) => {
  const { standing, number } = props;
  return (
    <Stack
      sx={{
        height: '100%',
        gap: 1,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Typography
        sx={{
          fontSize: 24,
          fontWeight: 500,
          lineHeight: 1.2,
          '&::first-letter': { textTransform: 'uppercase' },
        }}
      >
        {standing}
      </Typography>
      <Typography
        sx={{ color: 'text.secondary', fontVariantNumeric: 'tabular-nums' }}
      >
        {number}
      </Typography>
    </Stack>
  );
};
