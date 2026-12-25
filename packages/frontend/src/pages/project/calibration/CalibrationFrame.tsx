import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import { Box, Button, Stack, Typography } from '@mui/material';
import { type FC, type ReactNode } from 'react';
import { heightAroundContent } from '../../../components/window/windowSizes.js';
import { lowFrame, wideFrame } from './frameSizes.js';
import { useTallestSeen } from './useTallestSeen.js';

const aroundWindow = 16;

const wideHeight = `min(372px, calc(100dvh - ${heightAroundContent + aroundWindow}px))`;

export type CalibrationDevice = {
  icon: ReactNode;
  name: string;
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
  device: CalibrationDevice;
  middle: ReactNode;
  message: CalibrationMessage;
  secondary?: CalibrationAction;
  primary?: CalibrationAction;
};

export const CalibrationFrame: FC<CalibrationFrameProps> = (props) => {
  const { device, middle, message, secondary, primary } = props;
  const ref = useTallestSeen();

  return (
    <Box
      ref={ref}
      sx={{
        display: 'grid',
        columnGap: { xs: 5, md: 7 },
        gridTemplateColumns: 'minmax(0, 1fr)',
        gridTemplateRows: 'auto 302px 1fr auto',
        gridTemplateAreas: '"device" "middle" "words" "actions"',
        [wideFrame]: {
          height: wideHeight,
          minHeight: '0 !important',
          gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)',
          gridTemplateRows: 'auto 1fr auto',
          gridTemplateAreas: '"middle device" "middle words" "middle actions"',
        },
      }}
    >
      <Stack
        direction='row'
        sx={{
          gridArea: 'device',
          gap: 2,
          mb: 3,
          minHeight: 24,
          alignItems: 'center',
          color: 'text.secondary',
        }}
      >
        {device.icon}
        <Typography variant='body2' noWrap>
          {device.name}
        </Typography>
      </Stack>
      <Box sx={{ gridArea: 'middle', minHeight: 0 }}>{middle}</Box>
      <Stack
        role='status'
        sx={{ gridArea: 'words', gap: 1, pt: 1, minHeight: 76 }}
      >
        <Stack
          direction='row'
          sx={{ gap: 1.5, alignItems: 'center', color: message.color }}
        >
          {message.color === 'success.main' && (
            <CheckRoundedIcon fontSize='small' />
          )}
          <Typography
            component='h3'
            sx={{ fontSize: 18, fontWeight: 500, lineHeight: 1.35 }}
          >
            {message.headline}
          </Typography>
        </Stack>
        <Typography variant='body2' sx={{ color: 'text.secondary' }}>
          {message.body}
        </Typography>
      </Stack>
      <Box
        sx={{
          gridArea: 'actions',
          pt: 3.5,
          gap: 2,
          display: 'grid',
          gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
          '& .MuiButton-root': {
            px: 1,
            minHeight: 44,
            [lowFrame]: { fontSize: 'clamp(13px, 2.2vw, 1rem)' },
          },
        }}
      >
        {secondary && (
          <Button
            size='large'
            disabled={!secondary.onClick}
            onClick={secondary.onClick}
            sx={{ bgcolor: 'action.hover', gridColumn: 1 }}
          >
            {secondary.label}
          </Button>
        )}
        {primary && (
          <Button
            variant='contained'
            size='large'
            disabled={!primary.onClick}
            onClick={primary.onClick}
            sx={{ gridColumn: 2 }}
          >
            {primary.label}
          </Button>
        )}
      </Box>
    </Box>
  );
};
