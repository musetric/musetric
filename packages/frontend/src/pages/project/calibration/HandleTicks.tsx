import { Box, Typography } from '@mui/material';
import { type FC } from 'react';
import { type HandleScale } from './handleScale.js';

const tickRoom = 0.01;
const labelRoom = 0.12;

const tickLooks = {
  small: { width: '1px', height: 4, bgcolor: 'action.disabled' },
  medium: { width: '1px', height: 8, bgcolor: 'text.disabled' },
  large: { width: '1px', height: 14, bgcolor: 'text.secondary' },
  mark: { width: '2px', height: 14, bgcolor: 'text.primary' },
};

const getTickLook = (scale: HandleScale, tick: number) => {
  const { ticks, mark } = scale;
  if (tick === mark?.value) {
    return tickLooks.mark;
  }
  if (tick % ticks.large === 0) {
    return tickLooks.large;
  }
  return tick % ticks.medium === 0 ? tickLooks.medium : tickLooks.small;
};

export type HandleTicksProps = {
  scale: HandleScale;
};

export const HandleTicks: FC<HandleTicksProps> = (props) => {
  const { scale } = props;
  const { min, max, ticks, labels, mark } = scale;
  const getLeft = (value: number) => `${((value - min) / (max - min)) * 100}%`;
  const isClear = (value: number, room: number) =>
    mark === undefined || Math.abs(value - mark.value) >= room * (max - min);
  const steps = Array.from(
    { length: Math.floor((max - min) / ticks.small) + 1 },
    (_, index) => min + index * ticks.small,
  ).filter((tick) => isClear(tick, tickRoom));
  const named = labels
    .filter((value) => isClear(value, labelRoom))
    .map((value) => ({ value, label: String(value) }));

  return (
    <Box aria-hidden sx={{ position: 'relative', height: 32 }}>
      {[...steps, ...(mark ? [mark.value] : [])].map((tick) => (
        <Box
          key={tick}
          sx={{
            ...getTickLook(scale, tick),
            position: 'absolute',
            bottom: 0,
            left: getLeft(tick),
            transform: 'translateX(-50%)',
          }}
        />
      ))}
      {[...named, ...(mark ? [mark] : [])].map((name) => (
        <Typography
          key={name.value}
          noWrap
          sx={{
            position: 'absolute',
            top: 0,
            left: getLeft(name.value),
            transform: 'translateX(-50%)',
            overflow: 'visible',
            fontSize: 11,
            lineHeight: '14px',
            color: 'text.secondary',
          }}
        >
          {name.label}
        </Typography>
      ))}
    </Box>
  );
};
