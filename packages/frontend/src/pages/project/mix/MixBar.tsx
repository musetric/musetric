import { Box, Stack, Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { oneLineScreen } from './rowLayout.js';
import { VolumeBar, volumeBarWidth } from './VolumeBar.js';
import { volumeFullPercent } from './volumeStop.js';

export type MixBarProps = {
  heading: ReactNode;
  action?: ReactNode;
  label: string;
  percent: number;
  disabled?: boolean;
  onPress?: () => void;
  onChange: (percent: number) => void;
};

export const MixBar: FC<MixBarProps> = (props) => {
  const { heading, action, label, percent, disabled, onPress, onChange } =
    props;

  return (
    <Box
      sx={{
        display: 'grid',
        gridTemplateAreas: '"name value" "bar bar"',
        gridTemplateColumns: 'minmax(0, 1fr) auto',
        columnGap: 2,
        rowGap: 0.5,
        alignItems: 'center',
        [oneLineScreen]: {
          gridTemplateAreas: '"name bar value"',
          gridTemplateColumns: `128px ${volumeBarWidth}px 72px`,
          columnGap: 3,
        },
      }}
    >
      <Box sx={{ gridArea: 'name', minWidth: 0 }}>{heading}</Box>
      <Stack
        direction='row'
        sx={{
          gridArea: 'value',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 1,
          minHeight: 30,
        }}
      >
        <Typography
          variant='caption'
          sx={{
            color:
              percent > volumeFullPercent ? 'warning.main' : 'text.secondary',
          }}
        >
          {`${percent}%`}
        </Typography>
        {action}
      </Stack>
      <Box sx={{ gridArea: 'bar' }}>
        <VolumeBar
          label={label}
          percent={percent}
          disabled={disabled}
          onPress={onPress}
          onChange={onChange}
        />
      </Box>
    </Box>
  );
};
