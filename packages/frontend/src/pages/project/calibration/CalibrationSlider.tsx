import AddRoundedIcon from '@mui/icons-material/AddRounded';
import RemoveRoundedIcon from '@mui/icons-material/RemoveRounded';
import {
  IconButton,
  type IconButtonProps,
  Slider,
  type SliderProps,
  Stack,
} from '@mui/material';
import { type FC, useRef } from 'react';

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

const pressTypes = ['pointerdown', 'touchstart'];
const moveTypes = ['pointermove', 'touchmove'];
const pressReach = 0.08;
const holdReach = 0.03;
const pressLeastSteps = 5;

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
  color?: SliderProps['color'];
  onChange: (value: number) => void;
};

export const CalibrationSlider: FC<CalibrationSliderProps> = (props) => {
  const { text, label, lessLabel, moreLabel } = props;
  const { value, min, max, step, mark, markLabel, onChange } = props;
  const { color = 'primary' } = props;
  const caughtRef = useRef<number>(undefined);

  const catchOnMark = (type: string, next: number): number => {
    const pressed = pressTypes.includes(type);
    const caughtAt = caughtRef.current;
    caughtRef.current = undefined;
    if (mark === undefined || (!pressed && !moveTypes.includes(type))) {
      return next;
    }
    const within = (from: number, share: number) =>
      Math.abs(next - from) <= share * (max - min);
    const jumps = pressed && Math.abs(next - value) > pressLeastSteps * step;
    if (jumps && within(mark, pressReach)) {
      caughtRef.current = next;
      return mark;
    }
    if (!pressed && caughtAt !== undefined && within(caughtAt, holdReach)) {
      caughtRef.current = caughtAt;
      return mark;
    }
    return Math.abs(next - mark) <= step ? mark : next;
  };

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
        color={color}
        aria-label={label}
        getAriaValueText={() => text}
        min={min}
        max={max}
        step={step}
        value={value}
        marks={
          mark === undefined ? undefined : [{ value: mark, label: markLabel }]
        }
        onChange={(event, next) => {
          if (!Array.isArray(next)) {
            onChange(catchOnMark(event.type, next));
          }
        }}
        onChangeCommitted={() => {
          caughtRef.current = undefined;
        }}
        sx={{
          '&.MuiSlider-marked': { mb: 0 },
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
