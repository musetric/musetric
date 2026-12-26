import { Stack, type StackProps, Typography } from '@mui/material';
import { type FC } from 'react';

export const handleNumberSize = { value: 32, unit: 14 };

export type HandleNumberProps = Pick<StackProps, 'ref' | 'sx'> & {
  text: string;
  unit: string;
  color: 'primary' | 'textPrimary';
};

export const HandleNumber: FC<HandleNumberProps> = (props) => {
  const { ref, sx, text, unit, color } = props;

  return (
    <Stack
      ref={ref}
      direction='row'
      sx={[
        {
          height: 32,
          alignItems: 'baseline',
          justifyContent: 'center',
          gap: 1,
          whiteSpace: 'nowrap',
          fontVariantNumeric: 'tabular-nums',
        },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    >
      <Typography
        component='span'
        color={color}
        sx={{
          fontSize: handleNumberSize.value,
          fontWeight: 700,
          lineHeight: '32px',
          fontVariantNumeric: 'inherit',
        }}
      >
        {text}
      </Typography>
      <Typography
        component='span'
        sx={{
          fontSize: handleNumberSize.unit,
          fontWeight: 600,
          color: 'text.secondary',
        }}
      >
        {unit}
      </Typography>
    </Stack>
  );
};
