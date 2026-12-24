import { Typography, type TypographyProps } from '@mui/material';
import { type FC } from 'react';

const tailRoom = '2px';

export const CompactCaption: FC<TypographyProps> = (props) => {
  const { sx, ...typography } = props;

  return (
    <Typography
      variant='caption'
      noWrap
      {...typography}
      sx={[
        { lineHeight: 1, py: tailRoom, my: `-${tailRoom}` },
        ...(Array.isArray(sx) ? sx : [sx]),
      ]}
    />
  );
};
