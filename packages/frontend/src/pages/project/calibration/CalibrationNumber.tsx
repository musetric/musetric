import AddRoundedIcon from '@mui/icons-material/AddRounded';
import RemoveRoundedIcon from '@mui/icons-material/RemoveRounded';
import { IconButton, Slider, Stack, Typography } from '@mui/material';
import { type FC } from 'react';

export type CalibrationNumberProps = {
  text: string;
  source: string;
  note: string;
  label: string;
  lessLabel: string;
  moreLabel: string;
  value: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
};

export const CalibrationNumber: FC<CalibrationNumberProps> = (props) => {
  const { text, source, note, label, lessLabel, moreLabel } = props;
  const { value, max, step, onChange } = props;
  return (
    <>
      <Stack direction='row' sx={{ gap: 2.5, alignItems: 'baseline' }}>
        <Typography
          component='span'
          sx={{
            fontSize: 18,
            lineHeight: '24px',
            fontWeight: 500,
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {text}
        </Typography>
        <Typography variant='body2' noWrap sx={{ color: 'text.secondary' }}>
          {source}
        </Typography>
      </Stack>
      <Stack
        direction='row'
        sx={{ gap: 2.5, alignItems: 'center', height: 32, mx: -1 }}
      >
        <IconButton
          size='small'
          aria-label={lessLabel}
          disabled={value <= 0}
          onClick={() => {
            onChange(value - step);
          }}
        >
          <RemoveRoundedIcon fontSize='small' />
        </IconButton>
        <Slider
          aria-label={label}
          getAriaValueText={() => text}
          size='small'
          min={0}
          max={max}
          step={step}
          value={value}
          onChange={(_, next) => {
            if (!Array.isArray(next)) {
              onChange(next);
            }
          }}
          sx={{ py: 4 }}
        />
        <IconButton
          size='small'
          aria-label={moreLabel}
          disabled={value >= max}
          onClick={() => {
            onChange(value + step);
          }}
        >
          <AddRoundedIcon fontSize='small' />
        </IconButton>
      </Stack>
      <Typography
        variant='caption'
        noWrap
        sx={{ color: 'text.secondary', lineHeight: '16px' }}
      >
        {note}
      </Typography>
    </>
  );
};
