import { Slider, Stack, Typography, useTheme } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { playCrossedTick } from '../haptics.js';

const tickEvery = 10;
const fullPercent = 100;

export type MixBarProps = {
  heading: ReactNode;
  action?: ReactNode;
  label: string;
  percent: number;
  mostPercent: number;
  disabled?: boolean;
  onPress?: () => void;
  onChange: (percent: number) => void;
};

export const MixBar: FC<MixBarProps> = (props) => {
  const {
    heading,
    action,
    label,
    percent,
    mostPercent,
    disabled,
    onPress,
    onChange,
  } = props;
  const theme = useTheme();
  const strongEvery = mostPercent > fullPercent ? fullPercent : fullPercent / 2;
  const louder = percent > fullPercent;
  const fullAt = `${(fullPercent / percent) * 100}%`;

  return (
    <Stack sx={{ gap: 0.5 }}>
      <Stack
        direction='row'
        sx={{ justifyContent: 'space-between', alignItems: 'center', gap: 2 }}
      >
        {heading}
        <Stack direction='row' sx={{ alignItems: 'center', gap: 1 }}>
          <Typography
            variant='caption'
            sx={{ color: louder ? 'warning.main' : 'text.secondary' }}
          >
            {`${percent}%`}
          </Typography>
          {action}
        </Stack>
      </Stack>
      <Slider
        aria-label={label}
        getAriaValueText={(value) => `${value}%`}
        color={louder ? 'warning' : 'primary'}
        disabled={disabled}
        min={0}
        max={mostPercent}
        marks={Array.from(
          { length: mostPercent / tickEvery - 1 },
          (_, index) => ({ value: (index + 1) * tickEvery }),
        )}
        value={percent}
        onPointerDown={onPress}
        onChange={(_, value) => {
          playCrossedTick(
            percent,
            value,
            tickEvery,
            (tick) => tick % strongEvery === 0,
          );
          onChange(value);
        }}
        slotProps={{
          track: {
            style: louder
              ? {
                  background: `linear-gradient(to right, ${theme.palette.primary.main} ${fullAt}, ${theme.palette.warning.main} ${fullAt})`,
                }
              : undefined,
          },
        }}
        sx={{
          height: 4,
          py: '10px',
          '& .MuiSlider-rail': { bgcolor: 'action.selected', opacity: 1 },
          '& .MuiSlider-track': { border: 'none' },
          '& .MuiSlider-mark': {
            width: 2,
            height: 4,
            borderRadius: 0,
            opacity: 1,
            bgcolor: 'background.paper',
            backgroundImage: 'var(--Paper-overlay)',
          },
          [`& .MuiSlider-mark[data-index="${strongEvery / tickEvery - 1}"]`]: {
            width: 3,
          },
          '& .MuiSlider-thumb': { width: 18, height: 18 },
          '@media (any-pointer: coarse)': { py: '16px' },
        }}
      />
    </Stack>
  );
};
