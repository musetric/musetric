import { alpha, Box, Button, Chip, Stack, Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { lowScreen } from '../../../components/lowScreen.js';
import { heightAroundContent } from '../../../components/window/windowSizes.js';
import {
  CalibrationNumber,
  type CalibrationNumberProps,
} from './CalibrationNumber.js';

export const calibrationWidth = 880;

const lowWindowMargin = 16;
const bodyLineHeight = 1.43;

const songHeight = 'clamp(230px, calc(100vh - 318px), 430px)';

export type CalibrationLayout = 'gauge' | 'song';

type LayoutSizes = {
  upright: string;
  uprightAreas: string;
  figure: number;
  lowFigure: number;
};

const getLayoutSizes = (
  layout: CalibrationLayout,
  hasRow: boolean,
): LayoutSizes => {
  if (layout === 'gauge') {
    return {
      upright: '40px 240px 36px 76px auto',
      uprightAreas: '"device" "figure" "row" "words" "actions"',
      figure: 368,
      lowFigure: 296,
    };
  }
  const row = hasRow ? '36px' : '0px';
  return {
    upright: `40px 76px calc(${songHeight} - ${row}) ${row} auto`,
    uprightAreas: '"device" "words" "figure" "row" "actions"',
    figure: 424,
    lowFigure: 276,
  };
};

export type CalibrationDeviceState = {
  icon: ReactNode;
  name: string;
  state: string;
  set: boolean;
};

export type CalibrationMessage = {
  headline: string;
  body: string;
  color: string;
};

export type CalibrationAction = {
  label: string;
  onClick?: () => void;
};

export type CalibrationFrameProps = {
  layout: CalibrationLayout;
  device: CalibrationDeviceState;
  details: ReactNode;
  figure: ReactNode;
  row: ReactNode;
  message: CalibrationMessage;
  number?: CalibrationNumberProps;
  primary: CalibrationAction;
  secondary: CalibrationAction;
};

export const CalibrationFrame: FC<CalibrationFrameProps> = (props) => {
  const { layout, device, details, figure, row, message } = props;
  const { number, primary, secondary } = props;
  const sizes = getLayoutSizes(layout, Boolean(row));

  return (
    <Box
      sx={{
        display: 'grid',
        columnGap: 12,
        gridTemplateColumns: {
          xs: 'minmax(0, 1fr)',
          sm: 'minmax(0, 1fr) minmax(0, 352px)',
        },
        gridTemplateRows: {
          xs: sizes.upright,
          sm: '40px 84px 44px 1fr',
        },
        gridTemplateAreas: {
          xs: sizes.uprightAreas,
          sm: '"figure device" "figure words" "figure row" "figure actions"',
        },
        [lowScreen]: {
          columnGap: 8,
          gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 336px)',
          gridTemplateRows: '40px 78px 36px 1fr',
        },
      }}
    >
      <Stack
        direction='row'
        sx={{ gridArea: 'device', gap: 2.5, alignItems: 'center' }}
      >
        <Box sx={{ display: 'flex', color: 'text.secondary' }}>
          {device.icon}
        </Box>
        <Typography variant='body2' noWrap>
          {device.name}
        </Typography>
        <Chip
          size='small'
          label={device.state}
          sx={(theme) => {
            const color = device.set
              ? theme.palette.primary.main
              : theme.palette.warning.main;
            return {
              flex: 'none',
              bgcolor: alpha(color, 0.18),
              color,
              fontWeight: 500,
              fontVariantNumeric: 'tabular-nums',
            };
          }}
        />
        {details}
      </Stack>
      <Box
        sx={{
          gridArea: 'figure',
          height: { sm: sizes.figure },
          pt: { xs: 2, sm: 0 },
          display: 'flex',
          justifyContent: 'center',
          [lowScreen]: {
            height: `min(${sizes.lowFigure}px, calc(100dvh - ${heightAroundContent + lowWindowMargin}px))`,
          },
        }}
      >
        {figure}
      </Box>
      <Stack
        direction='row'
        sx={{ gridArea: 'row', gap: 3, alignItems: 'center' }}
      >
        {row}
      </Stack>
      {number ? (
        <Stack sx={{ gridArea: 'words', pt: 1 }}>
          <CalibrationNumber {...number} />
        </Stack>
      ) : (
        <Stack role='status' sx={{ gridArea: 'words', pt: 1, gap: 1 }}>
          <Typography
            variant='subtitle1'
            noWrap
            sx={{ fontWeight: 500, color: message.color }}
          >
            {message.headline}
          </Typography>
          <Typography
            variant='body2'
            sx={{
              color: 'text.secondary',
              lineHeight: bodyLineHeight,
              overflow: 'hidden',
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 2,
            }}
          >
            {message.body}
          </Typography>
        </Stack>
      )}
      <Box
        sx={{
          gridArea: 'actions',
          alignSelf: 'end',
          pt: 3,
          gap: 2,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          [lowScreen]: { pt: 1.5 },
        }}
      >
        <Button
          size='large'
          disabled={!secondary.onClick}
          onClick={secondary.onClick}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {secondary.label}
        </Button>
        <Button
          variant='contained'
          size='large'
          disabled={!primary.onClick}
          onClick={primary.onClick}
          sx={{ whiteSpace: 'nowrap' }}
        >
          {primary.label}
        </Button>
      </Box>
    </Box>
  );
};
