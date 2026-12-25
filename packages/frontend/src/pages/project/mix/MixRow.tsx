import { Box, Stack } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { volumeBarWidth } from './barParts.js';
import { oneLineScreen } from './rowLayout.js';

export type MixRowProps = {
  heading: ReactNode;
  value: ReactNode;
  children: ReactNode;
};

export const MixRow: FC<MixRowProps> = (props) => {
  const { heading, value, children } = props;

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
          gridTemplateColumns: `minmax(200px, 1fr) minmax(0, ${volumeBarWidth}px) 72px`,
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
        {value}
      </Stack>
      <Box sx={{ gridArea: 'bar' }}>{children}</Box>
    </Box>
  );
};
