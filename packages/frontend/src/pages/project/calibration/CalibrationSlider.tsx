import AddRoundedIcon from '@mui/icons-material/AddRounded';
import RemoveRoundedIcon from '@mui/icons-material/RemoveRounded';
import { IconButton, type IconButtonProps, Slider, Stack } from '@mui/material';
import { type FC } from 'react';

const StepButton: FC<IconButtonProps> = (props) => (
  <IconButton
    {...props}
    sx={{
      width: 40,
      height: 40,
      flex: 'none',
      bgcolor: 'action.selected',
      '&:hover': { bgcolor: 'action.focus' },
      '&.Mui-disabled': { bgcolor: 'action.hover' },
    }}
  />
);

export type CalibrationSliderProps = {
  text: string;
  label: string;
  lessLabel: string;
  moreLabel: string;
  value: number;
  min: number;
  max: number;
  step: number;
  mark?: number;
  markLabel?: string;
  fromMark?: boolean;
  onChange: (value: number) => void;
};

export const CalibrationSlider: FC<CalibrationSliderProps> = (props) => {
  const { text, label, lessLabel, moreLabel } = props;
  const { value, min, max, step, mark, markLabel, onChange } = props;
  const shareOf = (at: number) => ((at - min) / (max - min)) * 100;
  const filled =
    props.fromMark && mark !== undefined
      ? [shareOf(mark), shareOf(value)].toSorted((left, right) => left - right)
      : undefined;
  return (
    <Stack
      direction='row'
      sx={{ gap: 5, alignItems: 'center', width: '100%', height: 48 }}
    >
      <StepButton
        aria-label={lessLabel}
        disabled={value <= min}
        onClick={() => {
          onChange(value - step);
        }}
      >
        <RemoveRoundedIcon />
      </StepButton>
      <Slider
        color='primary'
        aria-label={label}
        getAriaValueText={() => text}
        min={min}
        max={max}
        step={step}
        value={value}
        marks={
          mark === undefined ? undefined : [{ value: mark, label: markLabel }]
        }
        onChange={(_, next) => {
          if (!Array.isArray(next)) {
            onChange(next);
          }
        }}
        sx={{
          '&.MuiSlider-marked': { mb: 0 },
          ...(filled && {
            '& .MuiSlider-track': {
              left: `${filled[0]}% !important`,
              width: `${filled[1] - filled[0]}% !important`,
            },
          }),
          '& .MuiSlider-mark': {
            width: 3,
            height: 14,
            borderRadius: 1,
            bgcolor: 'text.primary',
            opacity: 1,
          },
          '& .MuiSlider-markLabel': {
            top: 'calc(50% + 11px)',
            lineHeight: 1.2,
          },
        }}
      />
      <StepButton
        aria-label={moreLabel}
        disabled={value >= max}
        onClick={() => {
          onChange(value + step);
        }}
      >
        <AddRoundedIcon />
      </StepButton>
    </Stack>
  );
};
