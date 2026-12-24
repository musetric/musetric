import { Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { MixRow } from './MixRow.js';
import { VolumeBar } from './VolumeBar.js';
import { volumeFullPercent } from './volumeStop.js';

export type MixBarProps = {
  heading: ReactNode;
  action: ReactNode;
  label: string;
  percent: number;
  disabled?: boolean;
  onPress: () => void;
  onChange: (percent: number) => void;
};

export const MixBar: FC<MixBarProps> = (props) => {
  const { heading, action, label, percent, disabled, onPress, onChange } =
    props;

  return (
    <MixRow
      heading={heading}
      value={
        <>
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
        </>
      }
    >
      <VolumeBar
        label={label}
        percent={percent}
        disabled={disabled}
        onPress={onPress}
        onChange={onChange}
      />
    </MixRow>
  );
};
