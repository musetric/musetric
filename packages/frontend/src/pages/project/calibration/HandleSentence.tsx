import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import { Stack, Typography } from '@mui/material';
import { type FC } from 'react';
import { lowFrame } from './frameSizes.js';

export const toneColors = {
  calm: 'text.primary',
  working: 'primary.main',
  good: 'success.main',
  wrong: 'warning.main',
};

export type HandleWords = {
  text: string;
  tone: keyof typeof toneColors;
};

export type HandleSentenceProps = {
  words: HandleWords;
};

export const HandleSentence: FC<HandleSentenceProps> = (props) => {
  const { text, tone } = props.words;

  return (
    <Stack
      role='status'
      direction='row'
      sx={{
        height: 32,
        alignItems: 'center',
        justifyContent: 'center',
        gap: 1,
        color: toneColors[tone],
      }}
    >
      {tone === 'good' && <CheckRoundedIcon fontSize='small' />}
      <Typography
        noWrap
        sx={{
          fontSize: 15,
          '@media (max-width: 370px)': { fontSize: 14 },
          [lowFrame]: { fontSize: 'min(14px, 2vw)' },
        }}
      >
        {text}
      </Typography>
    </Stack>
  );
};
