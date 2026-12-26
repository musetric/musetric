import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import { Box, Stack, Typography } from '@mui/material';
import { type FC } from 'react';
import {
  CalibrationSlider,
  type CalibrationSliderProps,
} from './CalibrationSlider.js';
import { lowFrame } from './frameSizes.js';

const toneColors = {
  calm: 'text.primary',
  working: 'primary.main',
  good: 'success.main',
  wrong: 'warning.main',
};

export type HandleWords = {
  text: string;
  tone: keyof typeof toneColors;
};

export type CalibrationHandleProps = {
  words: HandleWords;
  slider: CalibrationSliderProps;
};

export const CalibrationHandle: FC<CalibrationHandleProps> = (props) => {
  const { words, slider } = props;
  const { text, tone } = words;

  return (
    <Box>
      <Stack
        direction='row'
        sx={{
          height: 28,
          alignItems: 'center',
          gap: 1.5,
          whiteSpace: 'nowrap',
        }}
      >
        <Stack
          role='status'
          direction='row'
          sx={{
            flex: '1 1 0',
            minWidth: 0,
            alignItems: 'center',
            gap: 1,
            color: toneColors[tone],
          }}
        >
          {tone === 'good' && <CheckRoundedIcon fontSize='small' />}
          <Typography
            variant='body2'
            noWrap
            sx={{ [lowFrame]: { fontSize: 'min(14px, 2vw)' } }}
          >
            {text}
          </Typography>
        </Stack>
        <Typography
          sx={{
            fontSize: 20,
            fontWeight: 500,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {slider.text}
        </Typography>
      </Stack>
      <CalibrationSlider
        {...slider}
        color={tone === 'good' ? 'success' : 'primary'}
      />
    </Box>
  );
};
